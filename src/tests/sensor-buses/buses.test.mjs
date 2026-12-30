import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createHost } from '../../cli/assembly.mjs';
import { experiment } from '../../cli/input.mjs';
import { decode } from '../../core/measurement/decode.mjs';
import { Recorder } from '../../core/measurement/recorder.ts';
import { attachRecorder } from '../../extension/src/timed-runtime.ts';
import { adjust } from '../../extension/src/adjustments.ts';
import { describeConnections } from '../../extension/src/report.ts';
import { verify } from '../../verification/index.mjs';
import { makeSession } from '../f429/page.mjs';
import { connect } from '../parity/client.mjs';

const dir = new URL('../../examples/f429/sensor-buses/', import.meta.url);
const assetsDir = new URL('../../lab/stm32-f4/', import.meta.url);
const resources = assetsDir.pathname;
const json = async (root, name) => JSON.parse(await readFile(new URL(name, root), 'utf8'));
async function input() {
  return {
    circuit: await json(dir, 'circuit.json'),
    assets: await json(assetsDir, 'sensor-buses.assets.json'),
    case: await json(dir, 'check.case.json'),
  };
}
const memory = slots => slots.map(slot => ({ uid: 'U1', address: 0x20000000 + 4 * slot, bytes: 4 }));
const values = (session, slots) => session.observe(memory(slots)).memory.map(row => row.value);

test('真实固件读取五种器件，OLED 与 UART 随照度一起变化', async () => {
  const report = await verify(await input(), { root: resources });
  assert.equal(report.status, 'pass', JSON.stringify(report.firstDifference));
});

test('插件图页与 CLI 的寄存器读回、像素、日志及各器件计数对齐', async () => {
  const data = await input();
  const standalone = await createHost().app.createSession(experiment(data, resources));
  const page = await makeSession(data.circuit, assetsDir, 'sensor-buses.bin');
  const { sim } = page;
  try {
    const { buses } = describeConnections(sim.board, sim.board);
    assert.deepEqual(buses.filter(b => b.uid === 'TH1' || b.uid === 'GY1' || b.uid === 'FL1')
      .map(b => [b.uid, b.address, b.lines.map(line => line.role)]),
    [['TH1', undefined, ['DATA']], ['GY1', undefined, ['SCK', 'MOSI', 'MISO', 'CS']], ['FL1', undefined, ['SCK', 'MOSI', 'MISO', 'CS']]]);
    const settings = new Map(sim.board.sensors.map(part =>
      [part.uid, sim.sensorFor(part.uid).inputs.map(field => ({ ...field }))]));
    let time = 0;
    for (const step of data.case.steps) {
      for (const cmd of step.inputs) {
        standalone.setInput(cmd);
        const result = adjust({ type:'input', ...cmd }, {
          session: sim, settings, board: sim.board, variations: new Map(), record() {},
        });
        assert.equal(result.kind, 'sensor');
      }
      time += step.us;
      standalone.advanceTo(time);
      page.advance(time);
      const checks = step.checks.filter(check => check.kind === 'memory');
      const snap = standalone.observe(checks.map(({ uid, address, bytes }) => ({ uid, address, bytes })));
      for (const { address, value } of snap.memory ?? []) {
        const bytes = Array.from({ length: 4 }, (_, i) => sim.cpu.debug.peek(address + i));
        assert.equal(Buffer.from(bytes).readUInt32LE(), value, 'at '+time+' µs, address '+address.toString(16));
      }
      for (const part of sim.board.sensors) assert.equal(sim.sensorFor(part.uid).reads, snap.devices[part.uid].reads);
      assert.deepEqual(sim.engine.peripherals.storage.get('FL1').snapshot(), snap.devices.FL1);
      assert.deepEqual(sim.engine.peripherals.displays.get('OLED1')(), snap.displays[0]);
      assert.equal(sim.console.raw, snap.controllers.U1.uart);
    }
  } finally {
    standalone.stop();
    page.stop();
  }
});

test('同一 F429 固件在独立求解和插件图页采样得到相同 DHT11 原始帧', async () => {
  const data = await input();
  const clips = [
    { channel: 'GND', net: 'GND', label: 'GND' },
    { channel: 'D2', net: 'DHT_DATA', label: 'TH1.DATA' },
  ];
  const headlessRecorder = new Recorder();
  headlessRecorder.begin(clips);
  headlessRecorder.request(1500);
  const standalone = await createHost().app.createSession(experiment(data, resources), { recorder: headlessRecorder });
  try {
    const page = await makeSession(data.circuit, assetsDir, 'sensor-buses.bin');
    try {
      const pageRecorder = new Recorder();
      attachRecorder(page.sim, pageRecorder, clips);
      pageRecorder.request(1500);
      for (let time = 250000; time <= 1500000; time += 250000) {
        standalone.advanceTo(time);
        page.advance(time);
      }
      function frames(recorder) {
        const { segment } = recorder.status();
        assert.ok(segment.done && !segment.full && segment.count > 80);
        const rows = [];
        for (let chunk = 0; rows.length < segment.count; chunk++)
          rows.push(...recorder.chunk(segment.id, chunk).rows);
        return decode(rows, segment.end, { protocol: 'dht11', x: 3, threshold: 1.65 })
          .map(f => [f.data, f.check]);
      }
      assert.deepEqual(frames(headlessRecorder), [['37 00 19 00 50', '校验通过']]);
      assert.deepEqual(frames(pageRecorder), frames(headlessRecorder));
    } finally { page.stop(); }
  } finally { standalone.stop(); }
});

test('单处断线、错地址、去上拉均出现对应故障，其他总线继续运行', async () => {
  const data = await input();
  const host = createHost();
  for (const [uid, role, net, watch, unaffected] of [
    ['LX1','SDA',null,[0,0xffffffff],[1,300]],
    ['LX1','ADDR','3V3',[0,0xffffffff],[2,0x58]],
    ['R3','N',null,[18,0xffffffff],[6,0xd4]],
    ['GY1','CS',null,[6,0],[10,0xef4016]],
    ['FL1','CS',null,[10,0],[6,0xd4]],
  ]) {
    const broken = structuredClone(data);
    broken.circuit.parts.find(p => p.uid === uid).terminals[role] = net;
    const request = experiment(broken, resources);
    if (uid === 'LX1' && role === 'ADDR') {
      const check = await host.app.validate(request);
      assert.match(check.warnings.join('\n'), /同时响应/);
    }
    const session = await host.app.createSession(request);
    try {
      session.advanceTo(uid === 'R3' ? 1450000 : 235000);
      assert.equal(values(session,[watch[0]])[0],watch[1],uid+' '+role);
      assert.equal(values(session,[unaffected[0]])[0],unaffected[1]);
    } finally { session.stop(); }
  }
  const recovered = await verify(data, { root: resources });
  assert.equal(recovered.status, 'pass');
});

test('同一 SPI 总线的第二颗 Flash 保持独立的编程和擦除状态', async () => {
  const data = await input();
  const original = data.circuit.parts.find(p => p.uid === 'FL1');
  data.circuit.parts.push({ ...original, uid:'FL2', ref:'FL2', terminals:{ ...original.terminals, CS:'3V3' } });
  const session = await createHost().app.createSession(experiment(data, resources));
  try {
    session.advanceTo(90000);
    const { devices } = session.observe();
    assert.deepEqual([devices.FL1.programs, devices.FL1.erases], [2,1]);
    assert.deepEqual([devices.FL2.programs, devices.FL2.erases, devices.FL2.reads], [0,0,0]);
  } finally { session.stop(); }
});

test('独立 MCP 发现五类器件并执行同一验收用例', async t => {
  const data = await input();
  const client = await connect(t, resources);
  const capabilities = await client.call('cosim_capabilities', {});
  for (const part of data.circuit.parts.slice(1,7))
    assert.ok(capabilities.devices.some(d => d.id === part.profile));
  const report = await client.call('cosim_verify', data);
  assert.equal(report.status, 'pass', JSON.stringify(report.firstDifference));
});
