import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, plan } from '../../verification/evaluate.mjs';
import { verify } from '../../verification/index.mjs';
import { cli, connect, json, sameEvidence } from '../parity/client.mjs';

const circuit = 'core/circuit/examples/button.json', assets = 'examples/headless/button.assets.json';
const scenario = 'examples/verification/pin.case.json';
const data = () => ({ circuit: json(circuit), assets: json(assets), case: json(scenario) });
const pin = (field, min, max) => ({ kind: 'pin', uid: 'U1', io: 5, field, min, max });
const branch = (uid, field, min, max) => ({ kind: 'branch', uid, field, min, max });

test('CLI 和 MCP 按同一用例分别检查 PA5 与 R1，动态改阻后用同一采样计算功率', async t => {
  const { call } = await connect(t);
  const { runId } = await call('cosim_verify', data());
  const report = await call('cosim_report', { runId });
  assert.equal(report.status, 'pass', JSON.stringify(report.firstDifference));
  assert.equal(report.caseVersion, 2);
  assert.equal(report.policy, 'explicit');
  assert.equal(report.steps[1].checks[0].network, 'LIGHT');
  assert.equal(report.steps[1].checks[2].path, '1 → 2');
  assert.deepEqual(report.evidence.samples.map(s => s.loads.find(p => p.uid === 'R1').r), [330, 330, 1000]);
  sameEvidence(report, cli(t, circuit, 0, assets, scenario));
});

for (const [title, closed, edit, checks] of [
  ['仅上拉电阻，无灯时 PA5 灌入电流为负', false, (parts, r) => {
    parts.splice(parts.findIndex(p => p.uid === 'D1'), 1);
    r.terminals = { P: '3V3', N: 'LIGHT' };
  }, [pin('ma', -9.17, -9.16), branch('R1', 'ma', 9.16, 9.17)]],
  ['独立电源指示灯亮，PA5 无电流', false, (_, r) => { r.terminals.P = '3V3'; },
    [pin('ma', -0.001, 0.001), branch('D1', 'ma', 3.82, 3.83)]],
  ['多负载并联时 PA5 流出总电流与灯支路电流不同', true, (parts, r) => {
    parts.push({ ...r, uid: 'R3', ref: 'R3', terminals: { P: 'LIGHT', N: 'GND' }, ohms: 1000 });
  }, [pin('ma', 6.37, 6.38), branch('D1', 'ma', 3.26, 3.27), branch('R3', 'ma', 3.10, 3.11)]],
]) {
  test(title, async () => {
    const input = data();
    const parts = input.circuit.parts;
    edit(parts, parts.find(p => p.uid === 'R1'));
    input.case.steps = [{ us: 80, inputs: [{ uid: 'SW1', name: 'closed', value: closed }], checks }];
    const report = await verify(input);
    assert.equal(report.status, 'pass', JSON.stringify(report.firstDifference ?? report.error));
    assert.equal(report.steps[0].checks.length, checks.length);
  });
}

test('模拟量允许过渡区，未接、缺样本、未停机与多支路歧义均不得通过', async () => {
  const input = data();
  const { evidence } = await verify(input);
  const check = () => evaluate(input.case, evidence).status;
  const row = evidence.samples[1].loads.find(r => r.uid === 'R1');
  evidence.samples[1].branches.push({ ...row, path: '3 → 4' });
  assert.equal(check(), 'unverified');
  for (const c of input.case.steps[1].checks.filter(c => c.kind === 'branch')) c.path = '1 → 2';
  assert.equal(check(), 'pass');
  row.ma = null;
  assert.equal(check(), 'unverified');
  const port = evidence.samples[0].controllers.U1.ports[5];
  input.case.steps = [{ us: 40, checks: [pin('volts', 1.5, 1.7)] }];
  evidence.samples.length = 1;
  Object.assign(port, { volts: 1.6, quality: 'transition' });
  assert.equal(check(), 'pass');
  for (const quality of ['floating', undefined]) {
    port.quality = quality;
    assert.equal(check(), 'unverified');
  }
  port.quality = 'valid';
  evidence.stopped = false;
  assert.equal(check(), 'unverified');
  evidence.stopped = true;
  delete port.volts;
  assert.equal(check(), 'unverified');
});

test('显式用例只判声明的观测，未声明策略的旧温控用例仍强制校验读取和保护响应', async () => {
  const input = data();
  const { evidence } = await verify(input);
  const step = input.case.steps[0];
  step.inputs = [{ uid: 'X', name: 'temperature', value: 22 }];
  const check = (version, policy) => evaluate({ ...input.case, version, policy }, evidence).status;
  assert.equal(plan(input.case).version, 1);
  assert.equal(check(2), 'pass');
  assert.equal(check(2, 'explicit'), 'pass');
  assert.throws(() => check(2, 'legacy-v1'), /policy/);
  assert.throws(() => check(3), /version/);
  assert.equal(check(1, 'explicit'), 'pass');
  assert.equal(check(1), 'unverified');
  assert.equal(check(1, 'legacy-v1'), 'unverified');
  for (const sample of [evidence.initial, ...evidence.samples]) sample.devices.X = { reads: 2 };
  step.checks = [{ kind: 'reads', uid: 'X', equals: 0 }];
  assert.equal(check(2), 'pass');
  assert.equal(check(1, 'explicit'), 'pass');
  assert.equal(check(1), 'unverified');
  evidence.samples[0].devices.X.reads++;
  assert.equal(check(2), 'fail');
  assert.throws(() => check(1, 'explict'), /policy/);
  for (const rule of [pin('mw', 0, 1), branch('R1', 'volts', 0, 1), { ...branch('R1', 'ma', 0, 1), path: ' ' }]) {
    step.checks = [rule];
    assert.throws(() => plan(input.case), /验收条件/);
  }
});
