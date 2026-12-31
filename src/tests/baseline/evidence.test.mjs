import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compare, Unverified } from './judge.mjs';
import { stimulate } from './legacy.mjs';

const root = new URL('../../', import.meta.url);
const load = path => JSON.parse(readFileSync(new URL(path, root)));

test('公开输入与 K01 摘要一致，F103 回差只复用课堂页的五步激励和灯态', () => {
  const { inputs } = load('examples/baseline/versions.json');
  for (const [file, digest] of Object.entries(inputs)) {
    const data = readFileSync(new URL('examples/baseline/' + file, root));
    assert.equal(createHash('sha256').update(data).digest('hex'), digest, file);
  }
  const { steps } = load('examples/acceptance/thermal-lab.json');
  const thermal = load('examples/baseline/thermal/cases.json').cases[0];
  assert.deepEqual(thermal.steps, steps.map(step => ({ ...step, read: true })));
});

test('模型缺失或拒绝温度输入时，断线反例也不能通过', () => {
  const step = { temperature: 30, read: false, error: true };
  for (const sensor of [undefined, {}, { model: { set: () => false } }]) {
    assert.throws(() => stimulate({ sensor }, step), Unverified);
  }
});

const spec = { ports: { PA5: 5 }, steps: [{ us: 200000, lit: false, read: true }] };
function point() {
  return {
    us: 200000, mA: 0, reads: 10, errors: 0,
    ports: { PA5: { drive: 0, level: false, ma: 0, volts: 0, quality: 'valid' } },
  };
}

test('缺观测点、读数、错误计数、电流或有效端口时返回未验证', () => {
  compare(spec, [point()], [point()]);
  assert.throws(() => compare(spec, [], []), Unverified);
  for (const patch of [
    { reads: undefined }, { errors: undefined }, { mA: null }, { mA: NaN }, { ports: {} },
    { ports: { PA5: { ...point().ports.PA5, quality: 'floating' } } },
  ]) {
    const sample = { ...point(), ...patch };
    assert.throws(() => compare(spec, [sample], [sample]), Unverified);
  }
});

test('相同的错误结果仍会失败，任一观测点的增量、时刻或端口差异也会失败', () => {
  const stale = { ...point(), reads: 0 };
  assert.throws(() => compare(spec, [stale], [stale]), assert.AssertionError);
  for (const patch of [
    { reads: 11 }, { us: 199999 }, { errors: 1 }, { mA: 0.001 },
    { ports: { PA5: { ...point().ports.PA5, volts: 0.1 } } },
  ]) {
    assert.throws(() => compare(spec, [point()], [{ ...point(), ...patch }]), assert.AssertionError);
  }
});

test('错址场景中，对端必须实际观察到地址，不能只凭空数据或错误中断通过', () => {
  const peer = { address: '0x53', ports: spec.ports, steps: [{ us: 200000, lit: false, error: true, bytes: [] }] };
  const result = { ...point(), errors: 1, addresses: [], bytes: [] };
  assert.throws(() => compare(peer, [result], [result]), Unverified);
  result.addresses.push({ byte: 0xa4, matched: false });
  compare(peer, [result], [result]);
  result.addresses[0].byte = 0xa6;
  assert.throws(() => compare(peer, [result], [result]), assert.AssertionError);
});

test('缺少构建资源或摘要不匹配时，仅分压可通过，进程退出码为 2', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cosim-k01-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Isolate the replay from any locally cached firmware, including on developer machines.
  for (const path of ['examples/baseline', 'tests/baseline', 'extension/src', 'sensor-sdk', 'core',
    'kernel/port.ts', 'kernel/sdk.ts', 'kernel/stm32f1', 'kernel/stm32', 'kernel/ESP', 'adapters']) {
    if (!existsSync(new URL(path, root))) continue;
    cpSync(new URL(path, root), join(dir, path), { recursive: true });
  }
  function run() {
    const file = join(dir, 'report.json');
    const fd = openSync(file, 'w');
    try {
      const result = spawnSync(process.execPath, ['tests/baseline/run.mjs', '--json'],
        { cwd: dir, stdio: ['ignore', fd, 'inherit'], timeout: 15000 });
      assert.ifError(result.error);
      assert.equal(result.status, 2);
    } finally {
      closeSync(fd);
    }
    const report = JSON.parse(readFileSync(file));
    assert.equal(report.status, 'unverified');
    assert.equal(report.results.length, 14);
    for (const row of report.results) {
      assert.equal(row.status, row.id.startsWith('divider-') ? 'pass' : 'unverified', row.id);
    }
    return report.results;
  }
  const rows = run();
  assert.match(rows.find(row => row.id === 'thermal-hysteresis').reason, /无法读取 hal\/hal.bin/);
  writeFileSync(join(dir, 'examples/baseline/circuits/thermal.json'), '{}');
  assert.match(run().find(row => row.id === 'thermal-hysteresis').reason, /SHA-256/);
});
