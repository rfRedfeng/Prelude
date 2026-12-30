import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { experiment } from '../../cli/input.mjs';
import { assembleCircuit } from '../../core/circuit/index.ts';
import { meterSnapshot } from '../../extension/src/multimeter.ts';
import { terminals } from '../../extension/src/probes.ts';
import { Recorder } from '../../extension/src/signals/recorder.ts';
import { attachRecorder, createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { installFamilies } from '../../kernel/families/index.ts';
import { legacyEnvironment as models } from '../../kernel/sdk.ts';

const resources = new URL('../../lab/debug-engines/', import.meta.url);
const load = file => JSON.parse(readFileSync(new URL(file, resources)));
const profile = 'stm32f103c8.soc.debug.virtual.v1';
if (!models.registry.list('device').includes(profile)) installFamilies(models, new Set(['stm32f103c8.soc']));

async function run(t, name, rewire) {
  const circuit = load(name + '.json');
  const assets = load(name + '.assets.json');
  const part = Object.fromEntries(circuit.parts.map(p => [p.uid, p]));
  rewire?.(part, circuit);
  const { board, electrical } = assembleCircuit(circuit, models);
  // Recreate only symbol locations. All electrical nodes come from the same
  // circuit loaded by the CLI, including any opening or reversal being tested.
  for (const [x, p] of board.parts.entries())
    p.pins = models.definition(p.profile).pins.map(({ number }) => ({ number, x, y: Number(number) }));
  const points = terminals(board, board);
  const { asset, firmware: [{ uid, engine, asset: file }] } = experiment({ circuit, assets }, fileURLToPath(resources));
  const image = models.targets.bind(board.mcu, file, await asset(file));
  const sim = await createTimedRuntime({
    board, image, asset, electrical, inputs: new Map(), engines: new Map([[uid, engine]]),
  });
  t.after(() => { try { sim.engine.stop(); } finally { sim.cpu.free(); } });
  const pin = net => {
    const p = points.find(v => v.net === net);
    assert.ok(p, 'no terminal for ' + net);
    return p.id;
  };
  function measure(device, positive = 'LIGHT', negative = 'GND', average = false) {
    const tick = sim.cpu.cycles();
    const result = meterSnapshot(board, points, sim, {
      device, positive: pin(positive), negative: pin(negative), average,
    });
    assert.equal(sim.cpu.cycles(), tick);
    assert.equal(result.branches.length, 1);
    return { ...result, branch: result.branches[0] };
  }
  function to(us) {
    const end = us * sim.cpu.cycles_per_us();
    assert.equal(sim.engine.runUntil(sim, end), end);
    assert.ok(sim.cpu.debug.retired() > 0);
  }
  return { sim, measure, to };
}

// 3.3 V GPIO with 30 Ω output impedance, 330 Ω series resistor and a
// forward-biased LED (2 V knee, 10 Ω dynamic resistance).
const current = 1000 * (3.3 - 2) / (30 + 330 + 10);
const high = 3.3 - 30 * current / 1000;
const dropR = 330 * current / 1000;
const dropD = high - dropR;
const near = (value, target) => assert.ok(Number.isFinite(value) && Math.abs(value - target) < 1e-5,
  'expected ' + target + ', got ' + value);

async function switchOn(t, rewire) {
  const controls = await run(t, 'cube-led', rewire);
  const { sim, to } = controls;
  to(4000);
  sim.engine.setContact('SW1', true);
  to(8000);
  assert.equal(sim.state.ports.get(5).drive, 3.3);
  return controls;
}

test('插件电表 · 开关固件带载、互换表笔、改变负载，测量不推进时钟', async t => {
  const { sim, measure, to } = await switchOn(t);
  const lamp = measure('D1');
  const resistor = measure('R1');
  assert.equal(lamp.branch.path, 'A → K');
  near(lamp.voltage, high);
  near(lamp.branch.ma, current);
  near(lamp.branch.drop, dropD);
  near(resistor.branch.ma, current);
  near(resistor.branch.drop, dropR);
  near(lamp.voltage, lamp.branch.drop + resistor.branch.drop);
  const swapped = measure('D1', 'GND', 'LIGHT');
  near(swapped.voltage, -high);
  assert.deepEqual(swapped.branch, lamp.branch);
  sim.engine.setLoad('R1', 1000);
  to(9000);
  near(measure('D1').branch.ma, 1.25);
  near(measure('R1').branch.drop, 1.25);
  sim.engine.setContact('SW1', false);
  to(13000);
  near(measure('D1').branch.ma, 0);
  near(measure('D1').voltage, 0);
});

test('插件电表 · 对调 R1 端子后支路电流与压降变号，LED 仍导通', async t => {
  const { measure } = await switchOn(t, ({ R1: { terminals: r } }) => { [r.P, r.N] = [r.N, r.P]; });
  const { branch } = measure('R1');
  assert.equal(branch.path, '1 → 2');
  near(branch.ma, -current);
  near(branch.drop, -dropR);
  near(branch.mw, current * dropR);
  near(measure('D1').branch.ma, current);
  near(measure('D1').voltage, high);
});

test('插件电表 · 对调 D1 极性后 PA5 保持输出，支路反偏且电流归零', async t => {
  const { measure } = await switchOn(t, ({ D1: { terminals: d } }) => { [d.A, d.K] = [d.K, d.A]; });
  const lamp = measure('D1', 'GND', 'ANODE');
  near(lamp.voltage, -3.3);
  near(lamp.branch.drop, -3.3);
  near(lamp.branch.ma, 0);
  near(measure('R1').branch.ma, 0);
  near(measure('R1').voltage, 3.3);
});

test('插件电表 · 浮空测点与支路均保留未知，接地参考仍可分辨实际零伏', async t => {
  const { measure } = await switchOn(t, ({ D1 }) => { D1.terminals.A = 'OPEN'; });
  const lamp = measure('D1', 'OPEN', 'GND');
  assert.equal(lamp.voltage, null);
  assert.equal(lamp.branch.drop, null);
  assert.equal(lamp.branch.ma, null);
  assert.equal(lamp.branch.mw, null);
  assert.equal(measure('R1', 'LIGHT', 'OPEN').voltage, null);
  near(measure('R1', 'GND', 'GND').voltage, 0);
  near(measure('R1').voltage, 3.3);
});

test('插件电表 · TIM3 负载接入示波器，50 ms 时间平均保留方向和实际功率', async t => {
  const { sim, measure, to } = await run(t, 'cube-tim3');
  const recorder = new Recorder();
  recorder.request(52);
  attachRecorder(sim, recorder, [
    { channel: 'D0', net: 'LIGHT', label: 'PA6' }, { channel: 'GND', net: 'GND', label: 'GND' },
  ]);
  to(2000); // Exclude startup and the first partial PWM period.
  const average = () => measure('R1', 'GND', 'LIGHT', true);
  assert.equal(average().coverageUs, 0);
  to(51999);
  const partial = average();
  assert.equal(partial.coverageUs, 49999);
  assert.equal(partial.voltage, null);
  assert.equal(partial.branch.ma, null);
  to(52000);
  const full = average();
  assert.equal(full.coverageUs, 50000);
  near(full.voltage, -high / 4);
  near(full.branch.ma, current / 4);
  near(full.branch.drop, dropR / 4);
  near(full.branch.mw, current * dropR / 4);
  near(measure('R1').branch.ma, 0);
  assert.ok(recorder.status().segment.done);
  const edges = recorder.chunk(1, 0).rows.filter(([ps]) => ps >= 2000e6);
  assert.equal(edges.length, 100);
  for (let i = 0; i < edges.length; i += 2) {
    near(edges[i][1], high);
    near(edges[i + 1][1], 0);
    near((edges[i + 1][0] - edges[i][0]) / 1e6, 250);
  }
});
