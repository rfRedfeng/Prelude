import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { verify } from '../../verification/index.mjs';
import { evaluate } from '../../verification/evaluate.mjs';

const json = async path => JSON.parse(await readFile(new URL('../../' + path, import.meta.url)));

async function experiment(name, circuit = name) {
  return {
    circuit: await json('core/circuit/examples/' + circuit + '.json'),
    assets: await json(name === 'button' ? 'examples/headless/button.assets.json' : 'examples/verification/thermal.assets.json'),
    case: await json('examples/verification/' + name + '.case.json'),
  };
}

function passed(report, times) {
  assert.equal(report.status, 'pass', JSON.stringify(report.firstDifference ?? report.reason));
  assert.equal(report.stopped, true);
  assert.ok(report.runId);
  assert.equal(report.firstDifference, null);
  assert.deepEqual(report.steps.map(step => step.timeUs), times);
  for (const step of report.steps) {
    assert.equal(step.status, 'pass');
    assert.ok(step.checks.length && step.checks.every(c => c.status === 'pass'));
  }
}

function actuals(report, kind, uid) {
  return report.steps.map(({ checks }) => checks.find(c => c.kind === kind && c.uid === uid).actual);
}

test('按键只改变 SW1 的 B 端网络，首处偏差在 80 µs 的 PA0，原判据可复测修复版', async () => {
  const data = await experiment('button');
  const original = structuredClone(data);
  const wrong = await json('examples/verification/button-wrong.json');
  const expected = structuredClone(data.circuit);
  expected.parts.find(p => p.uid === 'SW1').terminals.B = 'BROKEN';
  assert.deepEqual(wrong, expected);

  const bad = await verify({ ...data, circuit: wrong });
  assert.equal(bad.status, 'fail');
  assert.equal(bad.stopped, true);
  assert.equal(bad.steps[0].status, 'pass');
  const first = bad.firstDifference;
  assert.deepEqual([first.step, first.timeUs, first.kind, first.uid, first.io], [1, 80, 'port', 'U1', 0]);
  assert.equal(first.network, 'KEY');
  assert.deepEqual(first.expected, { level: true });
  assert.equal(first.actual, false);
  assert.equal(first.status, 'fail');

  const fixed = await verify(data);
  passed(fixed, [40, 80, 120, 160]);
  assert.notEqual(fixed.runId, bad.runId);
  assert.notEqual(fixed.hashes.circuit, bad.hashes.circuit);
  assert.equal(fixed.hashes.case, bad.hashes.case);
  assert.equal(fixed.hashes.assets, bad.hashes.assets);
  assert.deepEqual(fixed.models, bad.models);
  assert.deepEqual(actuals(fixed, 'current', 'D1').map(mA => +mA.toFixed(3)), [0, 3.514, 1.25, 0]);
  assert.deepEqual(data, original);
  assert.equal(bad.firstDifference.actual, false);
});

test('温控灯按五次窗口核对读取增量，两次 29 °C 保留不同灯态', async () => {
  const data = await experiment('thermal');
  assert.deepEqual(data.case.steps.map(step => step.inputs[0].value), [22.5, 29, 30, 29, 28]);
  const report = await verify(data);
  passed(report, [200000, 400000, 600000, 800000, 1000000]);
  assert.deepEqual(actuals(report, 'reads', 'U2'), [10, 11, 10, 11, 10]);
  assert.deepEqual(actuals(report, 'interrupts', 'U1'), [0, 0, 0, 0, 0]);
  assert.deepEqual(actuals(report, 'port', 'U1'), [false, false, true, true, false]);
});

test('同一会话两次断开 SDA 再复接，逐段核对新增读数、错误中断和灯电流', async () => {
  const data = await experiment('faults', 'thermal-switch');
  const report = await verify(data);
  passed(report, [55000, 110000, 165000, 220000]);
  assert.deepEqual(actuals(report, 'reads', 'U2'), [0, 2, 0, 3]);
  assert.deepEqual(actuals(report, 'interrupts', 'U1'), [10, 0, 8, 0]);
  assert.deepEqual(actuals(report, 'current', 'D1').map(mA => +mA.toFixed(3)), [0, 3.514, 0, 3.514]);
  assert.deepEqual(report.errorInterrupts.U1, [32]);
  assert.equal(evaluate(data.case, report.evidence, report).status, 'pass');
  // The normal event interrupt also fires. It cannot establish a bus fault.
  assert.ok(report.evidence.samples[0].controllers.U1.interrupts[31] > 0);
  data.case.steps[0].checks.find(c => c.kind === 'interrupts').irq = 31;
  assert.equal((await verify(data)).status, 'unverified');
});
