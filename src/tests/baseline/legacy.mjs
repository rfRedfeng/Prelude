import assert from 'node:assert/strict';
import { convert } from '../../extension/src/board.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { targets } from '../../extension/src/firmware.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { installBackend, installProcessor } from '../../kernel/sdk.ts';
import { advance } from '../../kernel/stm32f1/fixture.mjs';
import { hardware } from '../../kernel/stm32f1/hal/index.ts';
import { stm32f103 } from '../../kernel/stm32f1/index.ts';
import { requireEvidence, Unverified } from './judge.mjs';

const hal = hardware();
let installed = false;
let gpio;

export async function prepare(engine, resource) {
  if (!installed) {
    installProcessor(hal);
    installed = true;
  }
  if (engine === hal.backend.engine.id) return;
  if (!gpio) {
    resource('instantiate.mjs');
    const { instantiate } = await import('../../lab/stm32-f1/instantiate.mjs');
    gpio = stm32f103(instantiate);
    installBackend(hal.device.id, gpio.backend);
  }
  assert.equal(engine, gpio.backend.engine.id);
}

async function boot(spec, circuit, resource, peer) {
  const { symbols, components, wires } = structuredClone(circuit);
  for (const [pin, net] of Object.entries(spec.nets ?? {})) {
    const [uid, number] = pin.split('.');
    components[uid].pinInfoMap[number].net = net;
  }
  if (spec.loadOhm) components.R1.props.Value = String(spec.loadOhm);
  const board = convert(symbols, components, wires);
  board.pinSimulation = true;
  const prefix = spec.engine === hal.backend.engine.id ? 'hal/' : '';
  const asset = file => resource(prefix + file);
  const firmware = asset(spec.firmware);
  if (spec.resetVector) new DataView(firmware.buffer).setUint32(4, Number(spec.resetVector), true);
  const image = targets.bind(board.mcu, spec.firmware, firmware);
  return createTimedRuntime({
    board, image, asset: async file => asset(file), engines: new Map([['U1', spec.engine]]),
    pinDevices: peer ? [peer.device] : [], inputs: new Map(), electrical: defaults(),
  });
}

export function stimulate(sim, step) {
  if ('temperature' in step) {
    requireEvidence(sim.sensor?.model?.set?.('temperature', step.temperature) === true,
      '缺少 SHT31 模型或无法施加温度');
  }
  for (const key of ['SW1', 'SW2']) {
    if (key in step) sim.engine.setContact(key, step[key]);
  }
}

function counters(sim, step) {
  const counts = {};
  if ('read' in step) {
    requireEvidence(Number.isSafeInteger(sim.sensor?.reads), '缺少 SHT31 读取计数');
    counts.reads = sim.sensor.reads;
  }
  if ('read' in step || 'bytes' in step) {
    requireEvidence(sim.cpu.entries instanceof Map, '缺少中断记录');
    counts.errors = sim.cpu.entries.get(32) ?? 0;
  }
  return counts;
}

// Use the same runtime for all steps of a sequence. Never restart at a temperature change.
export async function replay(spec, circuit, resource, peer, parts) {
  let sim;
  try {
    sim = await boot(spec, circuit, resource, peer);
  } catch (error) {
    if (!spec.reject || error instanceof Unverified) throw error;
    assert.match(error.message, new RegExp(spec.reject));
    return { rejected: error.message };
  }
  try {
    assert.ok(!spec.reject, '故障未拦截，固件已启动');
    if (spec.sensor) {
      requireEvidence(sim.sensor?.model && sim.sensor.wiring, '缺少 SHT31 模型或地址');
      const { sda, scl, wiring } = sim.sensor;
      assert.deepEqual({ sda, scl, address: wiring.addr }, spec.sensor, 'SHT31 实际绑定');
    }
    if (peer) {
      assert.equal(sim.sensor, undefined);
      assert.equal(sim.recorder, undefined);
    }
    return spec.steps.map(step => {
      stimulate(sim, step);
      const before = counters(sim, step);
      for (let i = 0; i < parts; i++) advance(sim, step.us / parts);
      const delta = counters(sim, step);
      for (const key of Object.keys(delta)) delta[key] -= before[key];
      const ports = {};
      for (const [name, id] of Object.entries(spec.ports)) {
        ports[name] = { ...sim.state.ports.get(id), level: sim.state.levels.get(id) };
      }
      return {
        us: sim.cpu.cycles() / sim.cpu.cycles_per_us(), mA: sim.state.currents.get('D1'),
        ports, ...delta, ...(peer && { bytes: [...peer.bytes], addresses: [...peer.addresses] }),
      };
    });
  } finally {
    sim.engine.stop();
    sim.cpu.free();
  }
}
