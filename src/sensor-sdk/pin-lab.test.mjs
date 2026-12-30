import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { platform } from './platform.mjs';
import { pinLab } from './pin-lab.mjs';

const cpu = JSON.parse(readFileSync(new URL('examples/esp32c3.binding.json', import.meta.url)));

function plan(kit, ref) {
  const source = {
    ...cpu.match, sheet: 'original', ref, uid: ref + '-src',
    device: 'demo', library: 'local', symbol: 'S', x: 0, y: 0, rotation: 0, mirror: false,
    pins: cpu.pins.map((p, i) => ({
      ...p, x: i * 10, y: 0,
      net: ({ VDD: '3V3', GND: 'GND', IO5: ref === 'A' ? 'wireA' : 'wireB' })[p.role] ?? ref + '.' + p.number,
    })),
  };
  return [source, { ...kit.plan(source), primitiveId: ref, sheet: 'copy' }];
}

test('端点台架核验原图到图页再绑定，每个实例独立创建与释放，读取有限阻抗下的端口电流', () => {
  const kit = platform();
  kit.register(cpu);
  const lab = pinLab(kit, 'copy', {
    branches: [{ a: 'wireA', b: 'wireB', r: 1000 }, { a: 'wireB', b: 'GND', r: 10000 }],
  });
  const seen = [], disposed = [];
  const a = plan(kit, 'A');
  assert.throws(() => lab.bind(...a), /endpoint/);
  assert.throws(() => kit.registry.registerEndpoint(cpu.driver, {}), /工厂/);
  kit.registry.registerEndpoint(cpu.driver, ({ id, image }) => ({
    prepare() { return image[0] === 1 ? { IO5: 'high' } : {}; },
    commit(ns, v, ma) { seen.push([id, v.IO5, ma.IO5]); },
    dispose() { disposed.push(id); },
  }));
  const b = plan(kit, 'B');
  assert.throws(() => lab.bind(a[0], { ...a[1], sheet: 'original' }), /独立页/);
  const bad = structuredClone(b);
  bad[1].pins[1].net = 'miswired';
  assert.throws(() => lab.bind(...bad), /不一致/);
  lab.bind(...a);
  lab.bind(...b);
  assert.throws(() => lab.bind(...a), /重复/);
  // Test factory only. No MCU ISA is implemented by these two callbacks.
  const first = new Uint8Array([1]);
  lab.bindFirmware('A', first);
  first.fill(0);
  assert.throws(() => lab.start(), /B 尚未绑定/);
  lab.bindFirmware('B', new Uint8Array([2]));
  lab.start();
  assert.throws(() => lab.bindFirmware('A', first), /停止/);
  lab.runUntil(100);
  assert.deepEqual(seen.map(s => s[0]), ['A', 'B']);
  assert.ok(Math.abs(seen[0][2] - 3300 / 11030) < 1e-6);
  assert.ok(Math.abs(seen[1][1] - 33000 / 11030) < 1e-6);
  assert.equal(seen[1][2], 0);
  lab.stop();
  assert.deepEqual(disposed, ['B', 'A']);
  assert.throws(() => lab.runUntil(200), /启动/);
});

test('任一端点建模失败时，回收先前实例且不运行半张图', () => {
  const kit = platform();
  kit.register(cpu);
  let disposed = 0;
  kit.registry.registerEndpoint(cpu.driver, ({ id }) => {
    if (id === 'B') throw Error('无效实例');
    return { prepare() { return {}; }, commit() {}, dispose() { disposed++; } };
  });
  const lab = pinLab(kit, 'copy');
  for (const id of ['A', 'B']) {
    lab.bind(...plan(kit, id));
    lab.bindFirmware(id, new Uint8Array([1]));
  }
  assert.throws(() => lab.start(), /无效实例/);
  assert.equal(disposed, 1);
  assert.throws(() => lab.runUntil(10), /启动/);
});
