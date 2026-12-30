import assert from 'node:assert/strict';
import test from 'node:test';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { experiment, validateSteps } from '../../cli/input.mjs';
import { convert } from '../../extension/src/board.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { targets } from '../../extension/src/firmware.ts';
import { branchReadings, controllerReadings, resistorReadings } from '../../extension/src/readings.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { hardware, installF103 } from '../../kernel/stm32f1/hal/index.ts';
import { evaluate, plan } from '../../verification/evaluate.mjs';
import { digest } from '../../verification/index.mjs';
import { cli, connect, json, sameEvidence } from './client.mjs';

if (!legacyEnvironment.registry.list('device').includes(hardware().device.id)) installF103();

// Read the editor runtime directly and take the same JSON snapshot sent over stdio.
function sample(sim, pageWarnings) {
  const { state, engine, cpu } = sim;
  // Only the editor imports symbols. Preserve any solver and firmware warnings.
  assert.deepEqual(state.warnings.slice(0, pageWarnings.length), pageWarnings);
  const ports = Object.fromEntries(controllerReadings(sim.board, sim)[0].pins
    .map(({ io, volts, ma, drive, quality, sampledHigh, configuration }) =>
      [io, { volts, ma, drive, quality, level: sampledHigh, configuration }]));
  const devices = Object.fromEntries([...engine.peripherals.sensors].map(([uid, sensor]) => [uid, {
    reads: sensor.reads, address: sensor.wiring.addr, sda: sensor.sda, scl: sensor.scl,
    inputs: Object.fromEntries(sensor.inputs.map(field => [field.name, field.value])),
  }]));
  return JSON.parse(JSON.stringify({
    timeUs: cpu.cycles() / cpu.cycles_per_us(), currentsMA: Object.fromEntries(state.currents),
    loads: resistorReadings(sim.board, state.loads),
    controllers: { [sim.board.mcu.uid]: { ports, interrupts: cpu.interruptCounts(),
      uart: sim.uart, uartDropped: sim.console.rawDropped } },
    devices, branches: branchReadings(sim), warnings: state.warnings.slice(pageWarnings.length),
    omitted: sim.board.omitted?.map(item => item.uid) ?? [],
  }));
}

async function plugin(name, broken, data) {
  const { symbols, components, wires } = json('examples/baseline/circuits/' + name + '.json');
  if (broken) components.SW1.pinInfoMap[3].net = 'BROKEN';
  const board = convert(symbols, components, wires);
  const inferred = ref => ref + ' 按位号和阻值推断为电阻';
  const pageWarnings = name === 'button'
    ? ['SW1.2 未连接', 'SW1.4 未连接', inferred('R2'), inferred('R1')]
    : [inferred('R2'), inferred('R3'), inferred('R1')];
  assert.deepEqual(board.warnings, pageWarnings);
  board.pinSimulation = true;
  const { circuit } = fromBoard(board, legacyEnvironment);
  assert.deepEqual(circuit, data.circuit);
  const { asset, firmware } = experiment(data);
  assert.equal(firmware.length, 1);
  const [{ uid, engine, target, asset: file }] = firmware;
  const image = targets.bind(board.mcu, file, await asset(file));
  assert.deepEqual([uid, target], [image.uid, image.target]);
  const sim = await createTimedRuntime({
    board, image, asset, engines: new Map([[uid, engine]]), electrical: defaults(), inputs: new Map(),
  });
  const samples = [];
  let initial;
  try {
    sim.engine.runInterval(sim, 0, false);
    initial = sample(sim, pageWarnings);
    for (const { timeUs, inputs } of validateSteps(plan(data.case))) {
      for (const { uid, name, value } of inputs) {
        if (name === 'closed') sim.engine.setContact(uid, value);
        else if (name === 'ohms') sim.engine.setLoad(uid, value);
        else assert.ok(sim.sensorFor(uid)?.model.set(name, value));
      }
      // A plugin interval may yield at its UI deadline. Resume to the exact CPU cycle.
      const mhz = sim.cpu.cycles_per_us(), end = timeUs * mhz;
      while (sim.cpu.cycles() < end) {
        const before = sim.cpu.cycles();
        sim.engine.runInterval(sim, (end - before) / mhz / sim.engine.stepUs, true);
        assert.ok(sim.cpu.cycles() > before);
      }
      assert.equal(sim.cpu.cycles(), end);
      assert.ok(!sim.cpu.fault, sim.cpu.fault);
      samples.push(sample(sim, pageWarnings));
    }
  } finally {
    try {
      sim.engine.stop();
      assert.throws(() => sim.engine.runUntil(sim, 0), /已停止/);
    } finally { sim.cpu.free(); }
  }
  const evidence = { initial, samples, stopped: true };
  const result = evaluate(data.case, evidence);
  for (const { checks } of result.steps)
    for (const check of checks)
      if (check.kind === 'port') check.network = board.gpio.get(check.io);
  const hashes = { circuit: digest(circuit), assets: digest(data.assets), case: digest(data.case) };
  return JSON.parse(JSON.stringify({ ...result, hashes, evidence, evidenceHash: digest(evidence) }));
}

for (const [title, name, broken] of [
  ['按键错接', 'button', true], ['单线修复与换阻', 'button', false], ['五步温控回差', 'thermal', false],
]) {
  test(title + ' · CLI、stdio MCP 与插件源码逐点一致', async t => {
    const thermal = name === 'thermal';
    const circuit = broken ? 'examples/verification/button-wrong.json' : 'core/circuit/examples/' + name + '.json';
    const manifest = thermal ? 'examples/verification/thermal.assets.json' : 'examples/headless/button.assets.json';
    const checks = 'examples/verification/' + name + '.case.json';
    const data = { circuit: json(circuit), assets: json(manifest), case: json(checks) };
    const command = cli(t, circuit, broken ? 1 : 0, manifest, checks);
    const { call } = await connect(t);
    const { runId } = await call('cosim_verify', data);
    const report = await call('cosim_report', { runId });
    assert.deepEqual([command.origin, report.origin], ['cli', 'mcp']);
    sameEvidence(report, command);
    sameEvidence(await plugin(name, broken, data), command);

    assert.equal(command.status, broken ? 'fail' : 'pass');
    assert.ok(command.stopped);
    const { samples } = command.evidence;
    assert.deepEqual(samples.map(s => s.timeUs), thermal ? [200000, 400000, 600000, 800000, 1000000] : [40, 80, 120, 160]);
    assert.deepEqual(samples.map(s => +s.currentsMA.D1.toFixed(3)),
      thermal ? [0, 0, 3.514, 3.514, 0] : broken ? [0, 0, 0, 0] : [0, 3.514, 1.25, 0]);
    if (broken) {
      const { timeUs, network, uid, io, expected, actual } = command.firstDifference;
      assert.deepEqual([timeUs, network, uid, io, expected, actual], [80, 'KEY', 'U1', 0, { level: true }, false]);
    } else assert.equal(command.firstDifference, null);
    if (thermal) {
      const values = kind => command.steps.map(s => s.checks.find(c => c.kind === kind).actual);
      assert.deepEqual(values('reads'), [10, 11, 10, 11, 10]);
      assert.deepEqual(values('interrupts'), [0, 0, 0, 0, 0]);
      assert.deepEqual(values('port'), [false, false, true, true, false]);
    }
  });
}
