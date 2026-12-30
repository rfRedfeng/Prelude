import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { platform } from './platform.mjs';

const definition = JSON.parse(readFileSync(new URL('./examples/custom.json', import.meta.url), 'utf8'));
const send = (unit, command) => unit.transact({ profile: 'lab-lux-v1', request: [command] });

test('纯 JSON 自定义照度协议按环境值编码，错误配置与未知命令不产生读数', () => {
  const kit = platform();
  kit.register(definition);
  const unit = kit.bench(definition.id);
  const { steps } = JSON.parse(readFileSync(new URL('./examples/custom.steps.json', import.meta.url), 'utf8'));
  const results = steps.map((step) => {
    if (step.op === 'transact') return unit.transact(step);
    assert.equal(step.op, 'set');
    unit.set(step.name, step.value);
    return { status: 'set' };
  });
  assert.deepEqual(results, [
    { status: 'matched', reply: [] },
    { status: 'matched', reply: [3, 232] }, // 100.0 lx in tenths, big-endian
    { status: 'set' },
    { status: 'matched', reply: [] },
    { status: 'ignored' },
    { status: 'unsupported' },
    { status: 'matched', reply: [9, 201] }, // 250.5 lx
    { status: 'unsupported' },
  ]);
});

// Synthetic source and independent page snapshots exercise instance routing.
// No EDA client, firmware or pin-level transport is involved.
function fixture(ref, x) {
  const common = { ref, library: 'local', device: 'lux', symbol: 'four-pin', x, y: 20, rotation: 0, mirror: false };
  const source = {
    ...common, ...definition.match, sheet: 'P1', uid: 'source-' + ref,
    pins: definition.pins.map(({ number, label }, i) => ({
      number, label, x, y: 30 + i * 5, net: [ref + '_CMD', ref + '_DATA', '3V3', 'GND'][i],
    })),
  };
  const placed = {
    ...common, sheet: 'Sim1', primitiveId: 'body-' + ref, sourceSheet: 'P1', sourceUid: source.uid,
    model: definition.id, view: 'original',
    pins: [
      { number: '1', label: 'CMD', x, y: 30, net: ref + '_CMD' },
      { number: '2', label: 'DATA', x, y: 35, net: ref + '_DATA' },
      { number: '3', label: 'VDD', x, y: 40, net: '3V3' },
      { number: '4', label: 'GND', x, y: 45, net: 'GND' },
    ],
  };
  return { source, placed };
}

test('同型号双实例的协议状态、环境值与复位相互独立，错网拒绝挂载', () => {
  const kit = platform();
  kit.register(definition);
  const page = kit.page('Sim1');
  const left = fixture('LX7', 10);
  const right = fixture('LX23', 90);
  const miswired = structuredClone(right.placed);
  miswired.pins[1].net = left.placed.pins[1].net;
  assert.throws(() => page.attach(right.source, miswired), /net/);
  page.attach(left.source, left.placed);
  page.attach(right.source, right.placed);
  const a = page.select(left.placed.primitiveId);
  const b = page.select(right.placed.primitiveId);
  assert.notEqual(a.sourceUid, b.sourceUid);
  a.set('illuminance', 250.5);
  send(a, 16);
  assert.deepEqual(send(b, 32), { status: 'unsupported' });
  send(b, 16);
  a.reset();
  assert.deepEqual(send(a, 32), { status: 'unsupported' });
  assert.deepEqual(send(b, 32), { status: 'matched', reply: [3, 232] });
  b.set('illuminance', 6553.5);
  assert.throws(() => b.set('illuminance', 6553.6), /超范围/);
  send(b, 16);
  send(a, 16);
  assert.deepEqual(send(a, 32), { status: 'matched', reply: [9, 201] });
  assert.deepEqual(send(b, 32), { status: 'matched', reply: [255, 255] });
  page.clear();
  assert.throws(() => send(a, 16), /失效/);
});
