import assert from 'node:assert/strict';
import test from 'node:test';
import { createHost } from '../../cli/assembly.mjs';
import { capabilities } from '../../cli/index.mjs';
import { i2cSensors, pinSensors, storageModules } from '../../core/devices/catalogue.ts';
import { nodal } from '../../core/api/index.ts';

test('单独替换主控装配、器件集合和求解器，默认宿主不受影响', () => {
  const base = capabilities();
  const solver = { ...nodal, id: 'test-solver', create: (...args) => nodal.create(...args) };
  const custom = createHost({}, {
    solver, stm32: () => ({ errorInterrupts: new Map() }), devices: () => {},
  });
  const actual = capabilities(custom);
  assert.equal(actual.solver.id, solver.id);
  assert.ok(base.devices.some(d => d.mpn?.startsWith('STM32')));
  assert.ok(!actual.devices.some(d => d.mpn?.startsWith('STM32')));
  for (const module of [...i2cSensors, ...pinSensors, ...storageModules]) {
    assert.ok(base.devices.some(d => d.id === module.definition.id));
    assert.ok(!actual.devices.some(d => d.id === module.definition.id));
  }
  assert.deepEqual(capabilities(), base);
});
