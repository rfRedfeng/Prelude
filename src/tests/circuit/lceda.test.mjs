import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { assembleCircuit } from '../../core/circuit/index.ts';
import { convert } from '../../extension/src/board.ts';
import { compileBindings } from '../../extension/src/bindings.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { installF103 } from '../../kernel/stm32f1/hal/index.ts';

const load = path => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url)));
if (!legacyEnvironment.registry.list('device').includes('st.stm32f103c8t6.lqfp48.v1')) installF103();

// The synthetic resistors have a value but no part number. Confirm their
// two-pin model explicitly, just as the interactive binding form requires.
function resistors(raw) {
  return Object.fromEntries(raw.symbols.filter(p => /^R\d+$/.test(p.ref)).map(p =>
    [p.uid, { profile: 'generic.resistor', pins: { 1: '1', 2: '2' } }]));
}

for (const name of ['button', 'thermal', 'thermal-switch', 'wire']) {
  test(name + ' · 独立手写输入与固定图元、手动绑定入口的电气结构一致', () => {
    const raw = load('examples/baseline/circuits/' + name + '.json');
    const expected = load('core/circuit/examples/' + name + '.json');
    for (const board of [convert(raw.symbols, raw.components, raw.wires), compileBindings(raw, resistors(raw))]) {
      const { circuit, sources } = fromBoard(board, legacyEnvironment);
      assert.deepEqual(circuit, expected);
      assert.equal(sources.get('U1').physical.PA5, '15');
      assert.equal(sources.get('U1').physical.VDD3, '48');
      const assembled = assembleCircuit(circuit, legacyEnvironment).board;
      assert.deepEqual(assembled.gpio, board.gpio);
      assert.deepEqual(assembled.parts.map(p => p.nets), board.parts.map(p => p.nets));
    }
  });
}

test('符号脚号换绑保留在来源映射，LED 极性按模型端子回读', () => {
  const raw = load('examples/baseline/circuits/button.json');
  const board = compileBindings(raw, { ...resistors(raw), D1: { profile: 'xinglight.green', pins: { 1: '2', 2: '1' } } });
  const { circuit, sources } = fromBoard(board, legacyEnvironment);
  assert.deepEqual(sources.get('D1').physical, { K: '2', A: '1' });
  assert.deepEqual(circuit.parts.find(p => p.uid === 'D1').terminals, { K: 'ANODE', A: 'GND' });
  assert.equal(JSON.stringify(circuit).includes('physical'), false);
});
