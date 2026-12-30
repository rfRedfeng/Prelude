import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import { installSht31 } from '../../core/devices/sht31.ts';
import { TimedEngine } from '../../core/runtime/engine.ts';
import { createNodalSolver, Network } from '../../core/solver/index.ts';
import { convert } from '../../extension/src/board.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { targets } from '../../extension/src/firmware.ts';
import { controllerReadings } from '../../extension/src/readings.ts';
import { solvers } from '../../extension/src/signals/solver.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { hardware, installF103 } from '../../kernel/stm32f1/hal/index.ts';
import { compare } from '../baseline/judge.mjs';

const read = path => readFile(new URL('../../' + path, import.meta.url));
const baseline = async name => JSON.parse(await read('examples/baseline/' + name + '.json'));
const { resources } = await baseline('versions');
const paths = { 'button.bin': 'button.bin', 'hal.bin': 'hal/hal.bin', 'stm32f103.wasm': 'hal/stm32f103.wasm' };
const asset = createAssetReader(
  Object.entries(paths).map(([id, file]) => ({ id, sha256: resources[file] })),
  file => read('lab/stm32-f1/' + paths[file]),
);
if (!legacyEnvironment.registry.list('device').includes(hardware().device.id)) installF103();

// Count actual solver work in each host. A settle may drive pads more than once
// at the same tick. Only advance() commits time and must be strictly monotonic.
function instrument(factory) {
  const stats = { created: 0, disposed: 0, advances: 0, tick: 0, drives: [] };
  function solver(...args) {
    const network = factory(...args);
    assert.ok(network instanceof Network);
    stats.created++;
    const drive = network.drive.bind(network), advance = network.advance.bind(network);
    const dispose = network.dispose?.bind(network);
    network.drive = (pads, contacts, tick) => {
      stats.drives.push(tick);
      return drive(pads, contacts, tick);
    };
    network.advance = tick => {
      if (tick <= stats.tick) assert.fail('重复提交或倒退时钟 ' + tick);
      stats.advances++;
      stats.tick = tick;
      return advance(tick);
    };
    network.dispose = () => { stats.disposed++; dispose?.(); };
    return network;
  }
  return { solver, stats };
}

async function replay(t, spec) {
  const { symbols, components, wires } = await baseline('circuits/' + spec.circuit);
  for (const [pin, net] of Object.entries(spec.nets ?? {})) {
    const [uid, number] = pin.split('.');
    components[uid].pinInfoMap[number].net = net;
  }
  if (spec.loadOhm) components.R1.props.Value = String(spec.loadOhm);
  const board = convert(symbols, components, wires);
  board.pinSimulation = true;
  const { circuit } = fromBoard(board, legacyEnvironment);
  const models = createEnvironment(), drivers = new Map();
  installPassives(models);
  installF103(models);
  if (board.sensors.length) installSht31(models, drivers);
  const native = instrument(solvers.get()), standalone = instrument(createNodalSolver);
  const name = 'lceda.' + spec.id;
  solvers.register(name, native.solver);
  const app = createAssembler({ models, drivers, solver: standalone.solver });
  const image = targets.bind(board.mcu, spec.firmware, await asset(spec.firmware));
  const engine = hardware().backend.engine;
  const boot = t.mock.method(engine, 'boot');
  const firmware = [{ uid: board.mcu.uid, target: image.target, asset: spec.firmware, engine: engine.id }];
  // DC preflight visits configured loads once. Release the spy before timeline
  // sampling, where copying the resistance table is intentional.
  const electrical = defaults();
  let sweeps = 0;
  electrical.resistance[Symbol.iterator] = function () {
    sweeps++;
    return this.entries();
  };
  const sim = await createTimedRuntime({
    board, image, asset, electrical, inputs: new Map(), solver: name,
    engines: new Map([[board.mcu.uid, engine.id]]),
  });
  const left = [], right = [];
  let session;
  try {
    assert.equal(sweeps, 1, '重复计算初始直流工作点');
    delete electrical.resistance[Symbol.iterator];
    assert.ok(sim.engine instanceof TimedEngine);
    assert.equal(boot.mock.callCount(), 1);
    session = await app.createSession({ circuit, firmware, asset });
    assert.equal(boot.mock.callCount(), 2);
    // Match the headless session's initial settled sample before the first stimulus.
    sim.engine.runInterval(sim, 0, false);
    let us = 0;
    for (const step of spec.steps) {
      us += step.us;
      for (const uid of ['SW1', 'SW2']) {
        if (!(uid in step)) continue;
        session.setInput({ uid, name: 'closed', value: step[uid] });
        sim.engine.setContact(uid, step[uid]);
      }
      if ('temperature' in step) {
        session.setInput({ uid: 'U2', name: 'temperature', value: step.temperature });
        assert.ok(sim.sensor.model.set('temperature', step.temperature));
      }
      // The editor may yield to its event loop. Compare only at equal CPU cycles.
      const mhz = sim.cpu.cycles_per_us();
      const end = us * mhz;
      while (sim.cpu.cycles() < end) {
        const before = sim.cpu.cycles();
        sim.engine.runInterval(sim, (end - before) / mhz / sim.engine.stepUs, true);
        assert.ok(sim.cpu.cycles() > before);
      }
      session.advanceTo(us);
      assert.equal(sim.cpu.cycles(), end);
      assert.equal(native.stats.tick, end);
      assert.equal(standalone.stats.tick, end);
      const sample = session.observe();
      const controller = sample.controllers.U1;
      const interrupts = sim.cpu.interruptCounts();
      assert.deepEqual(interrupts, controller.interrupts);
      assert.equal(Object.hasOwn(interrupts, 999999), false);
      for (const [irq, count] of sim.cpu.entries) assert.equal(interrupts[irq], count);
      // Compare the actual panel fields, including configured mode even when an open drain releases.
      const ports = Object.fromEntries(controllerReadings(sim.board, sim)[0].pins
        .map(({ io, volts, ma, drive, quality, sampledHigh, configuration }) =>
          [io, { volts, ma, drive, quality, level: sampledHigh, configuration }]));
      assert.deepEqual(ports, controller.ports);
      assert.deepEqual(Object.fromEntries(sim.state.currents), sample.currentsMA);
      function append(list, time, currents, pins, reads, interrupts) {
        const prev = list.at(-1);
        const er = interrupts[32] ?? 0;
        list.push({
          us: time, mA: currents.D1,
          ports: Object.fromEntries(Object.entries(spec.ports).map(([name, io]) => [name, pins[io]])),
          ...(spec.sensor && { reads: reads - (prev?.total ?? 0), total: reads }),
          errors: er - (prev?.er ?? 0), er,
        });
      }
      append(left, sim.cpu.cycles() / mhz, Object.fromEntries(sim.state.currents), ports,
        sim.sensor?.reads, interrupts);
      append(right, sample.timeUs, sample.currentsMA, controller.ports, sample.devices.U2?.reads, controller.interrupts);
      assert.deepEqual(native.stats, standalone.stats);
    }
    compare(spec, left, right);
    assert.equal(boot.mock.callCount(), 2);
  } finally {
    try { session?.stop(); }
    finally {
      try { sim.engine.stop(); }
      finally { sim.cpu.free(); }
    }
  }
  for (const { stats } of [native, standalone]) {
    assert.equal(stats.created, 1);
    assert.equal(stats.disposed, 1);
    assert.ok(stats.advances > 0 && stats.drives.length > 0);
  }
}

for (const group of ['button', 'thermal', 'faults']) {
  const { cases, ...common } = await baseline(group + '/cases');
  for (const item of cases.filter(c => c.steps)) {
    test(item.id + ' · 插件与独立会话共用 HAL、调度和节点求解，逐点复核 K01', t => replay(t, { ...common, ...item }));
  }
}
