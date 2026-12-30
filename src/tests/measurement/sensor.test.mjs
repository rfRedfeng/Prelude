import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleCircuit, createAssembler, createEnvironment, installPassives } from '../../core/api/index.ts';
import thermal from '../../core/circuit/examples/thermal.json' with { type: 'json' };
import { installSht31 } from '../../core/devices/sht31.ts';
import { Peripherals } from '../../core/runtime/peripherals.ts';
import { Network } from '../../core/solver/network.ts';
import { hardware } from '../../kernel/stm32f1/hal/index.ts';

const models = createEnvironment(), drivers = new Map();
installPassives(models);
models.installProcessor(hardware());
installSht31(models, drivers);
const assembler = createAssembler({ models, drivers });
const sensor = c => c.parts.find(p => p.uid === 'U2');

function bind(circuit) {
  const { board, electrical } = assembleCircuit(circuit, models);
  const bus = new Peripherals();
  const parts = board.sensors.map(part => {
    const driver = drivers.get(part.profile);
    driver.validate({ board, part, models });
    return driver.install({ board, part, models, bus, mhz: 8 });
  });
  return { parts, board, bus, network: new Network(board, electrical, 8) };
}

test('错误接线在读取固件前拦截，缺少驱动不能按普通引脚跳过', async () => {
  let requests = 0;
  const fixture = { firmware: [], asset: () => { requests++; throw Error('unexpected asset'); } };
  for (const [role, net] of [['VDD', null], ['GND', '3V3'], ['ADDR', null], ['NRESET', '3V3']]) {
    const circuit = structuredClone(thermal);
    sensor(circuit).terminals[role] = net;
    await assert.rejects(assembler.validate({ circuit, ...fixture }), /U2.*(ADDR|NRESET)/);
  }
  await assert.rejects(createAssembler({ models }).validate({ circuit: thermal, ...fixture }), { code: 'missing_model' });
  assert.equal(requests, 0);
  assert.throws(() => installSht31(models, drivers), /重复/);
});

test('同一线路的冲突只诊断一次，每颗器件独立接收激励并保护观测值', () => {
  const circuit = structuredClone(thermal);
  circuit.parts.push({ ...structuredClone(sensor(circuit)), uid: 'U3', ref: 'U3' });
  const { parts: [a, b], board, bus } = bind(circuit);
  assert.equal(board.warnings.filter(w => /同时响应/.test(w)).length, 1);
  assert.equal(a.set('temperature', 30), true);
  assert.equal(a.set('humidity', 0), true);
  for (const [name, value] of [['temperature', 126], ['humidity', -1], ['humidity', NaN],
    ['temperature', '30'], ['temperature', true], ['not-a-field', 1]]) {
    assert.equal(a.set(name, value), false);
  }
  const observation = a.observe();
  observation.inputs.temperature = 100;
  assert.deepEqual(a.observe().inputs, { temperature: 30, humidity: 0 });
  assert.deepEqual(b.observe().inputs, { temperature: 22.5, humidity: 45 });
  assert.equal(a.observe().reads, 0);
  assert.equal(b.observe().reads, 0);
  bus.stop();
});

test('断线保留为运行时故障，ADDR 和两端子网络来自本次电路', () => {
  const circuit = structuredClone(thermal);
  Object.assign(sensor(circuit).terminals, { SDA: 'OPEN', ADDR: '3V3' });
  const { parts: [device], board, bus } = bind(circuit);
  assert.equal(device.observe().address, 0x45);
  assert.equal(device.observe().sda, 'OPEN');
  assert.equal(device.observe().scl, 'SCL');
  assert.ok(board.warnings.some(w => /SDA.*上拉/.test(w)));
  bus.stop();
});

test('只施加开漏驱动，传感器只应答已接通的地址，地址 ACK 不计作完整读取', () => {
  for (const address of [0x44, 0x45]) {
    const { parts: [device], bus, network } = bind(thermal);
    let tick = 0;
    function drive(sda, scl) {
      const now = ++tick;
      for (let i = 0; i < 4; i++) {
        const branches = [];
        if (!sda) branches.push({ a: 'SDA', b: 'GND', r: 30, drop: 0 });
        if (!scl) branches.push({ a: 'SCL', b: 'GND', r: 30, drop: 0 });
        bus.stamp(branches);
        network.drive(branches, new Set(), now);
        if (!bus.observe(now, network)) return network.digital('SDA');
      }
      assert.fail('未收敛');
    }
    drive(true, true);
    drive(false, true);
    for (let i = 7; i >= 0; i--) {
      const bit = !!((address << 1) & (1 << i));
      drive(false, false);
      drive(bit, false);
      drive(bit, true);
    }
    drive(true, false);
    assert.equal(drive(true, true), address !== 0x44);
    assert.equal(device.observe().reads, 0);
    bus.stop();
  }
});
