import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleCircuit } from '../../core/circuit/index.ts';
import { createEnvironment } from '../../core/registry/index.ts';
import { familyPackages } from '../../kernel/families/index.ts';
import { capabilities } from '../../cli/index.mjs';

const counts = { esp32: 35, esp32c5: 29, esp32c6: 31, esp32p4: 55, esp32p4rev3: 55, esp32s31: 60 };
const { gpio } = capabilities().experimental.esp32;
for (const pkg of familyPackages(new Set(Object.keys(counts)))) {
  const { id } = pkg.target;
  test(id + ' · 旧图端子迁移、扩展 GPIO 重开和缺脚检查', () => {
    const models = createEnvironment();
    models.installProcessor(pkg);
    const terminals = { VDD: '3V3', EN: '3V3', GND: 'GND', EP: null, IO2: 'A', IO4: 'B', IO5: 'C' };
    const raw = { version: 1, supply: { power: '3V3', ground: 'GND', volts: 3.3 }, omitted: [],
      parts: [{ uid: 'U1', ref: 'U1', profile: pkg.device.id, version: 1, terminals }] };
    const { board, circuit } = assembleCircuit(raw, models);
    assert.deepEqual([...board.gpio], [[2, 'A'], [4, 'B'], [5, 'C']]);
    assert.equal(Object.keys(terminals).length, 7);
    const saved = circuit.parts[0].terminals;
    assert.equal(Object.keys(saved).length, counts[id] + 4);
    assert.deepEqual(gpio[id], [...pkg.target.terminals.values()]);
    assert.deepEqual(gpio[id].slice(0, 3), [2, 4, 5]);
    if (id === 'esp32') assert.equal(saved.IO24, undefined);
    if (id === 'esp32s31') assert.equal(saved.IO41, undefined);
    const last = gpio[id].at(-1);
    saved['IO' + last] = 'HIGH_BANK';
    assert.equal(assembleCircuit(circuit, models).board.gpio.get(last), 'HIGH_BANK');
    delete saved.IO1;
    assert.throws(() => assembleCircuit(circuit, models), /缺端子 IO1/);
  });
}
