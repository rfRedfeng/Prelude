import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { load } from '../../cli/index.mjs';
import { evaluate, plan } from '../../verification/evaluate.mjs';
import { digest, saveReport, verify } from '../../verification/index.mjs';

const data = await load({
  circuit: new URL('../../core/circuit/examples/button.json', import.meta.url).pathname,
  assets: new URL('../../examples/headless/button.assets.json', import.meta.url).pathname,
  case: new URL('../../examples/verification/button.case.json', import.meta.url).pathname,
});

test('真实证据中删除时刻、删除电流、悬空、卡钟、未确认停止均不能通过', async () => {
  const report = await verify(data);
  assert.equal(report.status, 'pass');
  assert.equal(digest(report.evidence), report.evidenceHash);
  for (const change of [
    e => { delete e.samples[0].timeUs; },
    e => { e.samples[0].currentsMA.D1 = null; },
    e => { e.samples[0].branches[0].drop = null; },
    e => { e.samples[1].controllers.U1.ports[0].quality = 'floating'; },
    e => { e.samples[1].timeUs = e.samples[0].timeUs; },
    e => { e.stopped = false; }, e => { e.samples.pop(); },
  ]) {
    const evidence = structuredClone(report.evidence);
    change(evidence);
    assert.equal(evaluate(data.case, evidence).status, 'unverified');
  }
});

test('取消、事件预算耗尽、资源或模型缺失以及停止异常均为未验证', async () => {
  for (const options of [
    { budget: { cancelled: () => true } }, { budget: { maxEvents: 1 } },
    { root: new URL('./no-assets', import.meta.url).pathname },
    { sessionOptions: { recorder: { observe() {}, stop() { throw Error('stop failed'); } } } },
  ]) {
    const report = await verify(data, options);
    assert.equal(report.status, 'unverified');
    assert.ok(report.error);
  }
  const copy = structuredClone(data);
  copy.circuit.parts[0].profile = 'unknown';
  assert.equal((await verify(copy)).error.code, 'missing_model');
});

test('缺少故障触发或保护响应不能凭零读数通过，普通步骤拒绝复用旧读数', () => {
  const scenario = { version: 1, name: 'fault', steps: [{ us: 10, inputs: [{ uid: 'U2', name: 'temperature', value: 30 }],
    checks: [{ kind: 'reads', uid: 'U2', equals: 0 }] }] };
  const snapshot = timeUs => ({ timeUs, devices: { U2: { reads: 3 } } });
  const trace = { initial: snapshot(0), samples: [snapshot(10)], stopped: true };
  assert.equal(evaluate(scenario, trace).status, 'unverified');
  scenario.steps[0].checks = [{ kind: 'reads', uid: 'U2', min: 1 }];
  assert.equal(evaluate(scenario, trace).status, 'fail');
  scenario.steps[0].checks = [];
  assert.throws(() => plan(scenario), /验收条件/);
});

test('运行过程锁定输入并独立保存报告，重复目录不覆盖历史', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'cosim-proof-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const next = structuredClone(data);
  const pending = verify(next);
  next.case.steps[0].checks.length = 0;
  const report = await pending;
  assert.equal(report.hashes.case, digest(data.case));
  const dir = join(tmp, 'runs', 'first');
  await saveReport(dir, report);
  await assert.rejects(saveReport(dir, await verify(data)), { code: 'EEXIST' });
  assert.equal(JSON.parse(await readFile(join(dir, 'report.json'))).runId, report.runId);
});

test('只有实现已声明的中断计数才能提供零次证据', async () => {
  const example = structuredClone(data);
  const counter = { kind: 'interrupts', uid: 'U1', irq: 32, equals: 0 };
  example.case.steps = [{ us: 40, checks: [counter] }];
  assert.equal((await verify(example)).status, 'pass');
  counter.irq = 999999;
  assert.equal((await verify(example)).status, 'unverified');
});

test('闭合直接短接电源时不可凭灯灭通过', async () => {
  const example = structuredClone(data);
  example.circuit.parts.find(p => p.uid === 'SW1').terminals.B = 'GND';
  example.case.steps = [{ us: 40, inputs: [{ uid: 'SW1', name: 'closed', value: true }],
    checks: [{ kind: 'current', uid: 'D1', equals: 0 }] }];
  const report = await verify(example);
  assert.equal(report.status, 'unverified');
  assert.equal(report.error.code, 'invalid_input');
  assert.match(report.error.message, /短接|短路/);
});
