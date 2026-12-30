import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { load } from '../../cli/index.mjs';
import { evaluate, plan } from '../../verification/evaluate.mjs';
import { verify } from '../../verification/index.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = join(repo, 'lab/display');
const files = {
  assets: join(root, 'screens.assets.json'),
  circuit: join(repo, 'examples/display/circuit.json'),
  case: join(repo, 'examples/display/verify.json'),
};
let data, report;
before(async () => {
  execFileSync('bash', ['examples/display/build.sh'], { cwd: repo, stdio: 'inherit' });
  data = await load(files);
  report = await verify(data, { root });
});

test('双屏 v2 · 固件通过五个采样点的显式判据，像素坐标和整行空格保留在报告内', () => {
  assert.equal(report.status, 'pass', JSON.stringify(report.firstDifference ?? report.error));
  assert.equal(report.policy, 'explicit');
  assert.deepEqual(report.steps.map(s => s.timeUs), [150000, 350000, 600000, 700000, 950000]);
  const [left, right, text] = report.steps[2].checks;
  assert.deepEqual([left.x, left.y, left.actual, right.x, right.y, right.actual], [95, 42, false, 115, 42, true]);
  assert.deepEqual([text.row, text.actual], [1, 'PA0 HIGH   #0001']);
});

test('双屏 v2 · 只取消按下 SW1，600 ms 首个差异为左侧像素，第二行仍是低电平', async () => {
  const input = structuredClone(data);
  input.case.steps[2].inputs[0].value = false;
  const failed = await verify(input, { root });
  assert.equal(failed.status, 'fail');
  const { timeUs, uid, field, x, y, expected, actual } = failed.firstDifference;
  assert.deepEqual([timeUs, uid, field, x, y, expected, actual], [600000, 'U2', 'pixel', 95, 42, { equals: false }, true]);
  const text = failed.steps[2].checks[2];
  assert.deepEqual([text.status, text.row, text.actual], ['fail', 1, 'PA0 LOW    #0000']);
});

const pixel = { kind: 'display', uid: 'U2', field: 'pixel', x: 95, y: 42, equals: true };
const line = { kind: 'display', uid: 'U3', field: 'line', row: 1, equals: 'PA0 LOW    #0000' };
const scenario = rule => ({ version: 2, name: '单项证据', steps: [{ us: 350000, checks: [rule] }] });

function check(rule, edit = () => {}) {
  const sample = structuredClone(report.evidence.samples[1]);
  edit(sample.displays.find(d => d.uid === rule.uid), sample);
  const evidence = { initial: report.evidence.initial, samples: [sample], stopped: true };
  return evaluate(scenario(rule), evidence).steps[0].checks[0];
}

test('双屏 v2 · 缺帧、同 UID 多帧、残缺字节、坐标越界或不支持的字段不能判通过或失败', () => {
  for (const edit of [
    (_, s) => delete s.displays,
    (d, s) => s.displays.push(d),
    d => delete d.on,
    d => d.pixels.pop(),
    d => delete d.pixels[0],
    d => d.pixels[0] = 256,
    d => d.width = 0,
    d => d.warnings = ['未建模滚动'],
  ]) assert.equal(check(pixel, edit).status, 'unverified');
  for (const rule of [
    { ...pixel, uid: 'missing' }, { ...pixel, x: -1 }, { ...pixel, x: 128 }, { ...pixel, y: 64 },
    { ...line, row: 2 }, { ...line, uid: 'U2' },
    { kind: 'display', uid: 'U2', field: 'backlight', equals: false },
  ]) assert.equal(check(rule).status, 'unverified');
  assert.equal(check(line, d => d.lines[0] = '').status, 'unverified');
  assert.equal(check(line, d => d.warnings = ['未支持字形']).status, 'unverified');
  assert.equal(check({ ...line, equals: line.equals + ' ' }).status, 'fail');
});

test('双屏 v2 · 关屏时不读取隐藏文字，独立背光状态仍可验证', () => {
  const off = d => { d.on = false; d.pixels.fill(0); };
  assert.equal(check(line, off).status, 'unverified');
  assert.equal(check({ kind: 'display', uid: 'U3', field: 'on', equals: false }, off).status, 'pass');
  assert.equal(check({ kind: 'display', uid: 'U3', field: 'backlight', equals: true }, off).status, 'pass');
  assert.equal(check({ ...pixel, uid: 'U3', x: 0, y: 0, equals: false }, off).status, 'pass');
});

test('双屏 v2 · 像素按行补齐到字节，高位在左，拒绝混用坐标和错误的期望类型', () => {
  const edit = d => Object.assign(d, { width: 9, height: 2, pixels: [0, 0, 1, 128] });
  for (const x of [0, 7, 8])
    assert.equal(check({ ...pixel, x, y: 1, equals: x !== 0 }, edit).status, 'pass');
  for (const rule of [
    { ...pixel, y: 0.5 }, { ...pixel, row: 0 }, { ...pixel, equals: 1 }, { ...pixel, field: 'text' },
    { ...line, x: 1 }, { ...line, equals: true }, { ...line, row: '0' }, { ...line, field: 'on' },
  ]) assert.throws(() => plan(scenario(rule)), { code: 'case_format' });
});
