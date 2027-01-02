import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { modelTerminals } from '../../core/circuit/index.ts';
import { convert } from '../../extension/src/board.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { installF429 } from '../../kernel/stm32f4/index.ts';
import { device } from '../../kernel/stm32f4/target.ts';

if (!legacyEnvironment.registry.list('device').includes(device.id)) installF429();

export async function makeSession(circuit, assets, file) {
  const components = {}, profiles = {};
  const symbols = circuit.parts.map((part, i) => {
    profiles[part.uid] = part.profile;
    const model = legacyEnvironment.definition(part.profile);
    const wires = modelTerminals(model);
    const pins = model.pins.map(({ number, label }, index) => ({
      number, x: i * 100, y: index * 10, name: label, net: part.terminals[wires[index].key] || '',
    }));
    const value = part.ohms != null ? String(part.ohms)
      : part.farads ? String(part.farads) + 'F' : part.henries ? String(part.henries) + 'H' : '';
    components[part.uid] = {
      power: part.power,
      props: { Designator: part.ref, Value: value, Device: 'fixture', Symbol: 'fixture' },
      pinInfoMap: Object.fromEntries(pins.map(pin => [pin.number, pin])),
    };
    return { id: part.uid, uid: part.uid, ref: part.ref, pins };
  });
  const board = convert(symbols, components, [], profiles);
  board.pinSimulation = true;
  const reread = fromBoard(board, legacyEnvironment).circuit;
  assert.deepEqual(reread.parts, circuit.parts);
  const asset = name => readFile(new URL(name, assets));
  const image = legacyEnvironment.targets.bind(board.mcu, file, await asset(file));
  const sim = await createTimedRuntime({ board, image, asset, electrical: defaults(), inputs: new Map() });
  const { engine, cpu } = sim;
  return {
    sim,
    advance(us) {
      const end = us * engine.clock.mhz;
      assert.ok(cpu.cycles() <= end);
      do {
        const before = cpu.cycles();
        engine.runInterval(sim, (end - before) / (engine.stepUs * engine.clock.mhz), false);
        assert.ok(cpu.cycles() > before || before === end);
        assert.equal(cpu.fault, undefined);
      } while (cpu.cycles() < end);
      assert.equal(cpu.cycles(), end);
    },
    stop() { engine.stop(); cpu.free(); },
  };
}
