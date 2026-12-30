import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import { installSht31 } from '../../core/devices/sht31.ts';
import { hardware } from '../../kernel/stm32f1/hal/index.ts';
import { receiver } from '../../examples/baseline/wire/receiver.mjs';
import { compare } from '../baseline/judge.mjs';

const read = file => readFile(new URL('../../' + file, import.meta.url));
const json = async file => JSON.parse(await read(file));
const { resources } = await json('examples/baseline/versions.json');
const asset = createAssetReader(['hal.bin', 'hal-wire.bin', 'stm32f103.wasm'].map(id =>
  ({ id, sha256: resources['hal/' + id] })), id => read('lab/stm32-f1/hal/' + id));

const models = createEnvironment(), drivers = new Map();
installPassives(models);
models.installProcessor(hardware());
const wire = createAssembler({ models });
installSht31(models, drivers);
const thermal = createAssembler({ models, drivers });

async function replay(spec, parts) {
  const circuit = await json('core/circuit/examples/' + spec.circuit + '.json');
  // Apply the same physical faults as K01, using the roles of this component.
  for (const [key, net] of Object.entries(spec.nets ?? {})) {
    const terminal = { 'U2.1': 'SDA', 'U2.2': 'ADDR', 'U2.4': 'SCL' }[key];
    assert.ok(terminal);
    circuit.parts.find(p => p.uid === 'U2').terminals[terminal] = net;
  }
  const firmware = [{ uid: 'U1', target: 'stm32f103c8', engine: spec.engine, asset: spec.firmware }];
  const peer = spec.address && receiver(Number(spec.address));
  const app = peer ? wire : thermal;
  const session = await app.createSession({ circuit, firmware, asset }, { pinDevices: peer ? [peer.device] : [] });
  try {
    let time = 0;
    return spec.steps.map(step => {
      if ('temperature' in step) session.setInput({ uid: 'U2', name: 'temperature', value: step.temperature });
      if ('SW2' in step) session.setInput({ uid: 'SW2', name: 'closed', value: step.SW2 });
      const start = session.observe();
      for (let i = 0; i < parts; i++) session.advanceTo(time += step.us / parts);
      const sample = session.observe();
      const { ports, interrupts } = sample.controllers.U1;
      const result = {
        us: sample.timeUs, mA: sample.currentsMA.D1,
        ports: { PA5: ports[5], PB6: ports[22], PB7: ports[23] },
        errors: (interrupts[32] ?? 0) - (start.controllers.U1.interrupts[32] ?? 0),
      };
      if (peer) {
        assert.deepEqual(sample.devices, {});
        return { ...result, addresses: [...peer.addresses], bytes: [...peer.bytes] };
      }
      const { reads, address, sda, scl, inputs } = sample.devices.U2;
      assert.equal(inputs.temperature, step.temperature);
      assert.deepEqual({ sda, scl, address }, spec.sensor);
      return { ...result, reads: reads - start.devices.U2.reads };
    });
  } finally {
    session.stop();
    assert.equal(session.stopped, true);
  }
}

for (const name of ['thermal', 'faults', 'wire']) {
  const { cases, ...base } = await json('examples/baseline/' + name + '/cases.json');
  for (const scenario of cases) {
    test('独立 HAL · ' + scenario.id, async () => {
      const spec = { ...base, ...scenario };
      const a = await replay(spec, 1);
      const b = await replay(spec, 4);
      compare(spec, a, b);
      if (spec.id === 'thermal-hysteresis') assert.deepEqual(a.map(p => p.reads), [10, 11, 10, 11, 10]);
      if (spec.id === 'sda-reconnect') assert.deepEqual(a.map(p => p.reads), [0, 2, 0, 3]);
    });
  }
}

test('接入逻辑分析仪只读真实电压，开关采样不影响运行', async () => {
  const { Recorder } = await import('../../core/measurement/recorder.ts');
  const { decode } = await import('../../core/measurement/decode.mjs');
  const circuit = await json('core/circuit/examples/thermal.json');
  const firmware = [{ uid: 'U1', target: 'stm32f103c8', engine: 'stm32f1.hsi8', asset: 'hal.bin' }];
  async function run(recorder) {
    const session = await thermal.createSession({ circuit, firmware, asset }, { recorder });
    try {
      session.setInput({ uid: 'U2', name: 'temperature', value: 30 });
      session.advanceTo(25000);
      return session.observe();
    } finally { session.stop(); }
  }
  const recorder = new Recorder();
  recorder.begin([{ channel: 'GND', net: 'GND' }, { channel: 'D0', net: 'SDA' }, { channel: 'D1', net: 'SCL' }]);
  recorder.request(25);
  assert.deepEqual(await run(recorder), await run());
  const segment = recorder.status().segment;
  assert.ok(segment.done && !segment.full && segment.count > 0);
  const rows = [];
  for (let i = 0; rows.length < segment.count; i++) {
    const chunk = recorder.chunk(segment.id, i).rows;
    assert.ok(chunk.length > 0);
    rows.push(...chunk);
  }
  const frames = decode(rows, segment.end, { protocol: 'i2c', x: 1, y: 2, threshold: 1.65 });
  assert.deepEqual(frames.slice(0, 2).map(f => [f.label, f.data, f.check]), [
    ['0x44 写 ACK', '2C 06', 'A A A'],
    ['0x44 读 ACK', '6D B6 8D 73 33 01', 'A A A A A A N'],
  ]);
});
