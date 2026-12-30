import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { cli, connect, json, root, sameEvidence, temporary } from '../parity/client.mjs';

const correct = 'core/circuit/examples/button.json', wrong = 'examples/verification/button-wrong.json';
const assets = 'examples/headless/button.assets.json', scenario = 'examples/verification/button.case.json';
const data = { circuit: json(correct), assets: json(assets), case: json(scenario) };

test('独立目录的验收和调试工具不依赖旧工具或项目标识，按资源清单预检', async t => {
  const { call, send } = await connect(t);
  const { tools } = (await send('tools/list')).result;
  const old = json('examples/baseline/mcp-tools.json').tools.map(tool => tool.name);
  assert.deepEqual(tools.map(t => t.name), ['cosim_capabilities', 'cosim_validate', 'cosim_verify',
    'cosim_debug_start', 'cosim_debug_inspect', 'cosim_debug_step', 'cosim_debug_run_to',
    'cosim_debug_advance', 'cosim_debug_input', 'cosim_debug_stop', 'cosim_report']);
  for (const tool of tools) {
    assert.ok(!old.includes(tool.name));
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(!tool.inputSchema.required.some(k => /project|frame/i.test(k)));
    assert.equal(tool.inputSchema.required.includes('sessionId'), tool.name.startsWith('cosim_debug_') && tool.name !== 'cosim_debug_start');
  }
  const caps = await call('cosim_capabilities');
  assert.ok(caps.offline && caps.devices.some(d => d.target === 'stm32f103c8'));
  const checked = await call('cosim_validate', { circuit: data.circuit, assets: data.assets });
  assert.deepEqual(checked.engines, { U1: 'stm32f1.hsi8' });
});

test('错误接线在 80 µs 失败，单线修复后通过，两个完整报告均与真实 CLI 一致', async t => {
  const { call } = await connect(t);
  const bad = await call('cosim_verify', { ...data, circuit: json(wrong) });
  assert.equal(bad.status, 'fail');
  assert.equal(bad.origin, 'mcp');
  const { timeUs, network, uid, io, expected, actual } = bad.firstDifference;
  assert.deepEqual([timeUs, network, uid, io, expected, actual], [80, 'KEY', 'U1', 0, { level: true }, false]);
  const fixed = await call('cosim_verify', { ...data, previousRunId: bad.runId });
  assert.equal(fixed.status, 'pass');
  assert.ok(fixed.stopped);
  assert.notEqual(bad.runId, fixed.runId);
  assert.equal(bad.hashes.case, fixed.hashes.case);
  assert.deepEqual(fixed.comparison, { previousRunId: bad.runId, previousStatus: 'fail',
    firstDifference: bad.firstDifference, change: { kind: 'wiring', uid: 'SW1', pin: 'B', from: 'BROKEN', to: 'KEY' } });
  for (const [summary, command] of [[bad, cli(t, wrong, 1, assets, scenario)], [fixed, cli(t, correct, 0, assets, scenario)]]) {
    assert.ok(!('evidence' in summary));
    const full = await call('cosim_report', { runId: summary.runId });
    assert.equal(full.status, summary.status);
    sameEvidence(full, command);
  }
  const other = await connect(t);
  await other.call('cosim_report', { runId: bad.runId }, 'unknown_run');
  await call('cosim_report', { runId: 'unknown' }, 'unknown_run');
  await call('cosim_verify', { ...data, previousRunId: 'unknown' }, 'unknown_run');
});

test('温控灯五个 200 ms 窗口完整推进，读取增量和回差与 CLI 一致', async t => {
  const { call } = await connect(t);
  const circuit = 'core/circuit/examples/thermal.json';
  const manifest = 'examples/verification/thermal.assets.json';
  const checks = 'examples/verification/thermal.case.json';
  const summary = await call('cosim_verify', { circuit: json(circuit), assets: json(manifest), case: json(checks) });
  assert.equal(summary.status, 'pass', JSON.stringify(summary.error ?? summary.firstDifference));
  assert.equal(summary.stopped, true);
  const full = await call('cosim_report', { runId: summary.runId });
  const observations = kind => full.steps.map(s => s.checks.find(c => c.kind === kind).actual);
  assert.deepEqual(full.steps.map(s => s.timeUs), [200000, 400000, 600000, 800000, 1000000]);
  assert.deepEqual(observations('reads'), [10, 11, 10, 11, 10]);
  assert.deepEqual(observations('port'), [false, false, true, true, false]);
  sameEvidence(full, cli(t, circuit, 0, manifest, checks));
});

test('复测锁住判据、模型、引擎及其他端子，允许仅更换一份已声明的固件', async t => {
  const dir = temporary(t);
  for (const name of ['button.bin', 'revision.bin'])
    copyFileSync(join(root, 'lab/stm32-f1/button.bin'), join(dir, name));
  copyFileSync(join(root, 'lab/stm32-f1/hal/stm32f103.wasm'), join(dir, 'stm32f103.wasm'));
  const { call } = await connect(t, dir);
  const { runId } = await call('cosim_verify', data);
  const revision = d => {
    d.assets.firmware[0].asset = 'revision.bin';
    d.assets.resources[0].id = 'revision.bin';
  };
  for (const edit of [
    d => { d.case.steps[0].checks[0].level = true; },
    d => { d.circuit.parts[0].version++; },
    d => { d.circuit.parts[1].ohms++; },
    d => { d.circuit.parts[0].terminals = { A: 'KEY', B: '3V3', A2: null, B2: null }; },
    d => { d.assets.resources[1].sha256 = '0'.repeat(64); },
    d => { revision(d); d.circuit = json(wrong); },
  ]) {
    const next = structuredClone(data);
    edit(next);
    await call('cosim_verify', { ...next, previousRunId: runId }, 'retest_locked');
  }
  const next = structuredClone(data);
  revision(next);
  const replay = await call('cosim_verify', { ...next, previousRunId: runId });
  assert.equal(replay.comparison.change.kind, 'firmware');
  assert.equal(replay.status, 'pass');
});

test('资源根由启动方限制，缺固件保留未验证报告，禁止路径和宿主操作', async t => {
  const { call } = await connect(t, temporary(t));
  await call('cosim_validate', { circuit: data.circuit, assets: data.assets }, 'missing_asset');
  const report = await call('cosim_verify', data);
  assert.equal(report.status, 'unverified');
  assert.equal(report.stopped, false);
  assert.equal((await call('cosim_report', { runId: report.runId })).error.code, 'missing_asset');
  for (const key of ['root', 'resources', 'out', 'script', 'session'])
    await call('cosim_verify', { ...data, [key]: 'other' }, 'invalid_input');
  const traversal = structuredClone(data);
  traversal.assets.firmware[0].asset = traversal.assets.resources[0].id = '../button.bin';
  await call('cosim_verify', traversal, 'invalid_input');
  await call('cosim_verify', { ...data, circuit: correct }, 'invalid_input');
});

test('格式、字节、步数和总时长超限后仍能读取下一条请求', async t => {
  const { call, raw, send } = await connect(t);
  assert.equal((await raw('{')).error.code, -32700);
  assert.equal((await raw('x'.repeat(1024 * 1024 + 1))).error.code, -32600);
  assert.equal((await send('tools/call', { name: 'cosim_open' })).error.code, -32602);
  const step = data.case.steps[0];
  for (const steps of [Array(65).fill(step), [{ ...step, us: 5_000_001 }], [{ ...step, checks: Array(65).fill(step.checks[0]) }]])
    await call('cosim_verify', { ...data, case: { ...data.case, steps } }, 'limit');
  assert.deepEqual((await send('ping')).result, {});
});
