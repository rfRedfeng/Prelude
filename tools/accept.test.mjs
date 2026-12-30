import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { matchesFault, runSuite, uncovered } from './accept.mjs';

test('只接受已停机且首个偏差完全命中的断线对照', () => {
  const expect = { timeUs: 10000, kind: 'memory', uid: 'U1', address: 536870920, actual: 4294967295 };
  const report = { status: 'fail', stopped: true, firstDifference: { ...expect, status: 'fail', step: 0, io: undefined } };
  assert.ok(matchesFault(report, expect));
  for (const change of [{ status: 'pass' }, { status: 'unverified' }, { stopped: false }, { firstDifference: null }])
    assert.equal(matchesFault({ ...report, ...change }, expect), false);
  for (const key of Object.keys(expect)) {
    const incomplete = { ...expect };
    delete incomplete[key];
    assert.equal(matchesFault(report, incomplete), false);
    assert.equal(matchesFault(report, { ...expect, [key]: 0 }), false);
  }
});

test('新增登记和未命中的对照都算缺少覆盖', () => {
  const suites = [{ controls: [{ profile: 'tested', ok: true }, { profile: 'incorrect', ok: false }] }];
  assert.deepEqual(uncovered(suites, ['tested', 'incorrect', 'new']), ['incorrect', 'new']);
});

test('无对照的固件不能参加验收，资源缺失也不能通过', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'prelude-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'acceptance.json');
  await writeFile(path, '{"disconnect":[]}');
  await assert.rejects(runSuite(path, dir), /断线/);
  const valid = new URL('../src/examples/f429/sensor-buses/acceptance.json', import.meta.url);
  await assert.rejects(runSuite(fileURLToPath(valid), dir), { code: 'ENOENT' });
});
