import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createHost } from '../../cli/assembly.mjs';
import { experiment } from '../../cli/input.mjs';
import { makeSession } from '../f429/page.mjs';
import { attachRecorder } from '../../extension/src/timed-runtime.ts';
import { generatorConfig, generatorDefaults, generatorProfile } from '../../core/devices/signal-generator.ts';
import { Recorder } from '../../core/measurement/recorder.ts';
import { verify } from '../../verification/index.mjs';
import { connect } from '../parity/client.mjs';

const dir = new URL('../../examples/f429/generator/', import.meta.url);
const assetsDir = new URL('../../lab/stm32-f4/', import.meta.url);
const json = async url => JSON.parse(await readFile(url, 'utf8'));
const read = () => Promise.all([
  json(new URL('circuit.json', dir)), json(new URL('generator-exti.assets.json', assetsDir)),
  json(new URL('check.case.json', dir)),
]).then(([circuit, assets, scenario]) => ({ circuit, assets, case: scenario }));
const resources = new URL('../../lab/stm32-f4/', import.meta.url).pathname;
const pulse = 0x20000100;

function snapshot(session) {
  const s = session.observe([{ uid: 'U1', address: pulse, bytes: 4 }]);
  return { signal: s.controllers.U1.ports[114], source: s.devices.FG1, irq: s.controllers.U1.interrupts[8] ?? 0 };
}

function recorder() {
  const r = new Recorder();
  r.begin([{ channel: 'GND', net: 'GND', label: '地' }, { channel: 'D0', net: 'SIGNAL', label: 'PH2' }]);
  r.request(4);
  return r;
}

test('V01 · 真实 F429 EXTI、带载电压、导线断开和恢复，CLI 判据可重放', async () => {
  const data = await read();
  const normal = await verify(data, { root: resources });
  assert.equal(normal.status, 'pass', JSON.stringify(normal.firstDifference));
  const broken = structuredClone(data);
  broken.circuit.parts[1].terminals.OUT = null;
  const failure = await verify(broken, { root: resources });
  assert.equal(failure.status, 'fail');
  assert.equal(failure.firstDifference.timeUs, 200);
  assert.equal(failure.firstDifference.irq, 8);
  assert.equal(failure.firstDifference.actual, 0);
  broken.circuit.parts[1].terminals.OUT = 'SIGNAL';
  assert.equal((await verify(broken, { root: resources })).status, 'pass');
});

test('V01 · PWM 时钟和波形在插件装配与独立装配之间逐点一致', async () => {
  const data = await read();
  const a = recorder(), b = recorder();
  const config = { ...generatorDefaults, mode: 'pwm', dutyPercent: 25 };
  const standalone = await createHost().app.createSession(experiment(data, resources), { recorder: a });
  const page = await makeSession(data.circuit, assetsDir, 'generator-exti.bin');
  attachRecorder(page.sim, b, [{ channel:'GND',net:'GND',label:'地' }, { channel:'D0',net:'SIGNAL',label:'PH2' }]);
  b.request(4);
  const source = page.sim.engine.peripherals.generators.get('FG1');
  try {
    standalone.advanceTo(100);
    page.advance(100);
    standalone.setInput({ uid: 'FG1', name: 'dutyPercent', value: 25 });
    standalone.setInput({ uid: 'FG1', name: 'mode', value: 'pwm' });
    source.configure(config);
    for (const at of [110, 349, 350, 700, 1110, 2140, 3099, 3101, 4000]) {
      standalone.advanceTo(at);
      page.advance(at);
      const current = snapshot(standalone);
      assert.equal(source.snapshot().driveV, current.source.driveV);
      assert.deepEqual(source.snapshot(), current.source);
      assert.equal(page.sim.cpu.interruptCounts()[8] ?? 0, current.irq);
    }
    const rows = r => {
      const seg = r.status().segment;
      assert.equal(seg.done, true);
      assert.equal(seg.full, false);
      return r.chunk(seg.id, 0).rows;
    };
    const edges = data => data.slice(1).filter((row, i) => (row[1] > 2.31) !== (data[i][1] > 2.31))
      .map(row => [row[0] / 1e6, row[1] > 2.31]);
    const expected = [[100,true],[350,false],[1100,true],[1350,false],[2100,true],[2350,false],[3100,true],[3350,false]];
    assert.deepEqual(edges(rows(a)), expected);
    assert.deepEqual(edges(rows(b)), expected);
  } finally {
    standalone.stop();
    page.stop();
  }
});

test('V01 · 单次脉冲需显式触发，实例隔离，关闭释放，低电平和接地校验', async () => {
  const data = await read();
  data.circuit.parts[2].ohms = 1000;
  data.circuit.parts.push({ ...data.circuit.parts[1], uid: 'FG2', ref: 'FG2', terminals: { OUT: 'AUX', GND: null } });
  const session = await createHost().app.createSession(experiment(data, resources));
  const set = (name,value,uid='FG1') => session.setInput({uid,name,value});
  try {
    assert.throws(() => generatorConfig({ ...generatorDefaults, highV: 5 }), /范围/);
    assert.throws(() => generatorConfig({ ...generatorDefaults, lowV: 3, highV: 2 }), /低电平/);
    assert.throws(() => set('trigger', true), /脉冲模式/);
    set('mode','pulse'); set('pulseUs',20);
    set('mode','dc','FG2');
    session.advanceTo(100);
    assert.equal(snapshot(session).irq, 0);
    assert.equal(session.observe().devices.FG2.connected,false);
    assert.equal(session.observe().devices.FG2.driveV,null);
    set('trigger',true);
    session.advanceTo(110);
    assert.equal(snapshot(session).source.driveV,3.3);
    assert.equal(snapshot(session).irq,1);
    session.advanceTo(120);
    assert.equal(snapshot(session).source.driveV,0);
    session.advanceTo(200);
    assert.equal(snapshot(session).irq,1);
    set('trigger',true);
    session.advanceTo(210);
    assert.equal(snapshot(session).irq,2);
    set('mode','off');
    session.advanceTo(220);
    assert.equal(snapshot(session).source.driveV,null);
    assert.equal(snapshot(session).source.ma,null);
    assert.ok(Math.abs(snapshot(session).signal.volts) < 1e-9);
  } finally { session.stop(); }
});

test('V01 · 独立 stdio MCP 查询能力并运行同一 F429 用例', async t => {
  const data = await read();
  const client = await connect(t, resources);
  const capabilities = await client.call('cosim_capabilities', {});
  assert.ok(capabilities.devices.some(d => d.id === generatorProfile));
  const r = await client.call('cosim_verify', data);
  assert.equal(r.status,'pass',JSON.stringify(r.firstDifference));
});
