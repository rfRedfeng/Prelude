import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { installUart } from '../../adapters/transport/uart.ts';
import { assembleCircuit, createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import c3 from './c3.json' with { type: 'json' };
import assets from './c3.assets.json' with { type: 'json' };
import { installSht31 } from '../../core/devices/sht31.ts';
import { Peripherals } from '../../core/runtime/peripherals.ts';
import { Network } from '../../core/solver/network.ts';
import { installEsp } from '../../kernel/ESP/index.ts';

// Cross-connect the UART endpoints on a synthetic board. The CPU is not
// booted here. This test exercises only the two connector models and wires.
const connector = (uid, profile, RX, TX) => ({
  uid, ref: uid, version: 1, profile, terminals: { VDD: '3V3', GND: 'GND', RX, TX },
});
const circuit = {
  ...c3,
  parts: [...c3.parts.filter(p => p.uid !== 'U2'), connector('A', 'prelude.com-uart.v1', 'BA', 'AB'),
    connector('B', 'prelude.mqtt-uart.v1', 'AB', 'BA')],
};

function makeBus(configs = [], factories = [], input = circuit) {
  const models = createEnvironment(), drivers = new Map();
  installPassives(models);
  installEsp(models);
  installUart(models, drivers, new Map(configs), new Map(factories));
  const { electrical, board } = assembleCircuit(input, models);
  const devices = board.parts.filter(p => drivers.has(p.profile)).map(part => {
    const context = { part, board, models };
    const driver = drivers.get(part.profile);
    driver.validate(context);
    return { context, driver };
  });
  const mhz = 8;
  const bus = new Peripherals();
  const net = new Network(board, electrical, mhz);
  const [a, b] = devices.map(({ context, driver }) => driver.install({ ...context, bus, mhz }));
  let now = 0;
  function settle() {
    for (let n = 0; n < 8; n++) {
      const branches = [];
      bus.stamp(branches);
      net.drive(branches, new Set(), now);
      if (!bus.observe(now, net)) return;
    }
    assert.fail('UART endpoint did not settle');
  }
  settle();
  function advanceTo(us) {
    if (bus.queued) settle();
    while (now < us * mhz) {
      const next = Math.min(us * mhz, bus.next);
      assert.ok(next > now);
      now = next;
      settle();
    }
    return structuredClone([a.observe(), b.observe()]);
  }
  return { a, b, advanceTo, bus };
}

const replay = [{ atUs: 75, bytes: [0, 255, 65] }, { atUs: 500, bytes: [49, 13, 10] }];

test('串口离线重放 · 双向电压解码、同刻和跨步观察、记录完整收发时刻', () => {
  const configs = [['A', { replay }], ['B', { replay: [{ atUs: 75, bytes: [0xa5] }] }]];
  const whole = makeBus(configs), steps = makeBus(configs);
  assert.deepEqual(steps.advanceTo(74)[0].transmitted, []);
  assert.equal(steps.advanceTo(75)[0].transmitted[0].tick, 600);
  assert.equal(steps.advanceTo(150)[1].rxBytes, 0);
  assert.equal(steps.advanceTo(200)[1].rxBytes, 1);
  assert.equal(steps.advanceTo(480)[0].remainingFrames, 1);
  const result = steps.advanceTo(1200);
  assert.deepEqual(result, whole.advanceTo(1200));
  const [a, b] = result;
  assert.equal(a.mode, 'offline');
  assert.equal(b.mode, 'offline');
  assert.equal(a.ticksPerUs, 8);
  assert.equal(a.txBytes, 6);
  assert.equal(b.rxBytes, 6);
  assert.equal(a.errors + b.errors, 0);
  assert.deepEqual(a.received.map(row => row.byte), [0xa5]);
  assert.deepEqual(b.received.map(row => row.byte), [0, 255, 65, 49, 13, 10]);
  assert.deepEqual(a.transmitted.map(({ tick, bytes }) => ({ atUs: tick / a.ticksPerUs, bytes })), replay);
  assert.equal(a.truncated || b.truncated, false);
  assert.equal(a.remainingFrames, 0);
  steps.bus.stop();
  whole.bus.stop();
});

test('默认离线，手动字节仅作用于本会话，其他实例没有输入', () => {
  const first = makeBus(), second = makeBus();
  assert.equal(first.a.set('url', 'wss://invalid.invalid'), false);
  assert.equal(first.a.set('byte', 256), false);
  assert.equal(first.a.set('byte', 0x13), true);
  assert.deepEqual(first.advanceTo(500)[1].received.map(v => v.byte), [0x13]);
  assert.equal(second.advanceTo(500)[1].rxBytes, 0);
  first.bus.stop();
  second.bus.stop();
});

test('串口预检 · 非法端点、错配授权、回放和宿主混用均在打开端点前拒绝', () => {
  let calls = 0;
  const host = { profile: 'prelude.com-uart.v1', open: () => { calls++; } };
  for (const binding of [
    { baud: 0 }, { url: 'wss://invalid.invalid' }, { replay: [{ atUs: -1, bytes: [1] }] },
    { replay: [{ atUs: 2, bytes: [1] }, { atUs: 1, bytes: [2] }] },
    { replay: [{ atUs: 1, bytes: [256] }] },
  ]) assert.throws(() => makeBus([['A', binding]], [['A', host]]), /串口|波特率|回放/);
  assert.throws(() => makeBus([], [['B', host]]), /授权/);
  assert.throws(() => makeBus([['A', { replay }]], [['A', host]]), /冲突/);
  for (const [role, value] of [['VDD', null], ['RX', 'AB'], ['TX', '3V3']]) {
    const bad = structuredClone(circuit);
    bad.parts.find(p => p.uid === 'A').terminals[role] = value;
    assert.throws(() => makeBus([], [['A', host]], bad), /共地|短接|直连/);
  }
  assert.equal(calls, 0);
});

test('预检与安装之间撤销、替换或新增的端点均不能打开，离线回放保持隔离', () => {
  const models = createEnvironment(), drivers = new Map(), access = new Map();
  installPassives(models);
  installEsp(models);
  installUart(models, drivers, new Map([['B', { replay }]]), access);
  const bus = new Peripherals();
  let opens = 0;
  function factory(profile = 'prelude.com-uart.v1') {
    return { profile, open() { opens++; return { stop() {}, receive() {} }; } };
  }
  function prepare(uid = 'A') {
    const { board } = assembleCircuit(circuit, models);
    const part = board.parts.find(p => p.uid === uid);
    const driver = drivers.get(part.profile);
    const context = { board, part, models };
    driver.validate(context);
    return () => driver.install({ ...context, bus, mhz: 8 });
  }
  const host = factory();
  access.set('A', host);
  const revoked = prepare();
  access.delete('A');
  assert.throws(revoked, /授权已变更/);
  const offline = prepare();
  access.set('A', host);
  assert.throws(offline, /授权已变更/);
  const replaced = prepare();
  access.set('A', factory());
  const concurrent = prepare();
  assert.throws(replaced, /授权已变更/);
  access.get('A').open = factory().open;
  assert.throws(concurrent, /授权已变更/);
  const replayOnly = prepare('B');
  access.set('B', factory('prelude.mqtt-uart.v1'));
  assert.throws(replayOnly, /回放冲突/);
  assert.equal(opens, 0);
  const approved = prepare();
  assert.equal(approved().observe().mode, 'host');
  assert.equal(opens, 1);
  bus.stop();
});

test('宿主能力只注入指定实例，停止后所有旧回调失效，无真实端口', () => {
  let closes = 0, submit;
  const seen = [];
  const host = {
    profile: 'prelude.com-uart.v1',
    open(send) {
      submit = send;
      return { receive: (byte, tick) => seen.push({ byte, tick }), stop: () => closes++ };
    },
  };
  const session = makeBus([], [['A', host]]);
  const data = Uint8Array.of(0x42);
  assert.ok(submit(data));
  data[0] = 0;
  assert.equal(session.b.set('byte', 0x43), true);
  const [a, b] = session.advanceTo(200);
  assert.equal(a.mode, 'host');
  assert.equal(b.mode, 'offline');
  assert.deepEqual(seen, a.received);
  assert.deepEqual(seen.map(item => item.byte), [0x43]);
  assert.deepEqual(b.received.map(item => item.byte), [0x42]);
  session.bus.stop();
  session.bus.stop();
  assert.equal(closes, 1);
  assert.equal(submit(Uint8Array.of(1)), false);
});

const hashes = {
  'text.bin': '579d628a8a91bab376be177e0e3f9aa96f01f6c4d4a8db9ce74aa16caefe1273',
  'at.bin': '4e5966f5aa3e261700019311118632f45819529492cae32aff5609a026faf309',
};
const asset = createAssetReader([
  ...assets.resources.filter(({ id }) => id === 'c3.wasm' || id === 'c3.rom'),
  ...Object.entries(hashes).map(([id, sha256]) => ({ id, sha256 })),
], async id => {
  const folder = Object.hasOwn(hashes, id) ? 'mqtt-thermal' : 'c3-core';
  try { return await readFile(new URL('../../lab/' + folder + '/' + id, import.meta.url)); }
  catch { throw Error('未验证，缺少本地测试资源 ' + id); }
});

async function c3Replay(at, disconnected = false) {
  const circuit = structuredClone(c3);
  const controller = circuit.parts.find(p => p.uid === 'U1');
  Object.assign(controller.terminals, { IO4: 'MCU_TX', IO3: 'MCU_RX' });
  circuit.parts.push(connector('J1', at ? 'prelude.mqtt-uart.v1' : 'prelude.com-uart.v1',
    'MCU_TX', disconnected ? 'OPEN' : 'MCU_RX'));
  const frame = (atUs, line) => ({ atUs, bytes: [...new TextEncoder().encode(line + '\r\n')] });
  const prefix = at ? '+MQTTSUBRECV:0,"lab/01/led",1,' : '';
  const replay = [frame(610000, prefix + '1'), frame(680000, prefix + '0')];
  if (at) replay.unshift(frame(150000, 'OK'));
  const models = createEnvironment(), drivers = new Map();
  installEsp(models);
  installPassives(models);
  installSht31(models, drivers);
  installUart(models, drivers, new Map([['J1', { replay }]]));
  const firmware = [{ ...assets.firmware[0], asset: at ? 'at.bin' : 'text.bin' }];
  const session = await createAssembler({ models, drivers }).createSession({ circuit, firmware, asset });
  try {
    const observations = [590000, 655000, 725000].map(time => {
      session.advanceTo(time);
      return session.observe();
    });
    const [before, on, off] = observations;
    assert.ok(before.devices.U2.reads > 0);
    assert.equal(before.currentsMA.D1, 0);
    assert.ok(disconnected ? on.currentsMA.D1 === 0 : on.currentsMA.D1 > 3.50 && on.currentsMA.D1 < 3.53);
    assert.equal(off.currentsMA.D1, 0);
    const link = off.devices.J1;
    assert.equal(link.mode, 'offline');
    assert.equal(link.errors, 0);
    assert.equal(link.remainingFrames, 0);
    assert.equal(link.truncated, false);
    assert.deepEqual(link.transmitted.map(({ tick, bytes }) => ({ atUs: tick / link.ticksPerUs, bytes })), replay);
    const text = String.fromCharCode(...link.received.map(item => item.byte));
    assert.ok(text.includes('22.50'));
    if (at) {
      assert.ok(text.includes('AT+MQTTSUB=0,"lab/01/led",0'));
      for (const bit of ['1', '0']) assert.ok(text.includes('AT+MQTTPUB=0,"lab/01/led/state","' + bit + '",0,0'));
    }
    if (disconnected) assert.ok(off.warnings.some(w => w.includes('J1 TX 未连接')));
  } finally { session.stop(); }
}

test('C3 编译固件 · 同一文本回放驱动 LED，断开 TX 后仍有温度上行但无灯控', async () => {
  await c3Replay(false);
  await c3Replay(false, true);
});
test('C3 编译固件 · 离线 AT 回放核对订阅、温度、GPIO 与两次状态回报', () => c3Replay(true));
