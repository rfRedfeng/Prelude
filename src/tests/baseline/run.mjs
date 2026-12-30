// K01 replays the pre-migration path. It neither builds resources nor starts an EDA host.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compare, requireEvidence, Unverified } from './judge.mjs';

const root = new URL('../../', import.meta.url);
const inputs = new URL('examples/baseline/', root);
const lab = new URL('lab/stm32-f1/', root);
const digest = data => createHash('sha256').update(data).digest('hex');

function checked(dir, manifest, file) {
  let data;
  try {
    data = readFileSync(new URL(file, dir));
  } catch {
    throw new Unverified('无法读取 ' + file);
  }
  requireEvidence(digest(data) === manifest[file], 'SHA-256 不匹配 ' + file);
  return data;
}

async function divider({ supplyV, upperOhm, lowerOhm, expectedV }) {
  const { voltages } = await import('../../sensor-sdk/nodal.mjs');
  const solution = voltages(new Map([['VCC', supplyV], ['GND', 0]]), new Set(['OUT']), [
    { a: 'VCC', b: 'OUT', r: upperOhm, drop: 0 },
    { a: 'OUT', b: 'GND', r: lowerOhm, drop: 0 },
  ]);
  const volts = solution.get('OUT');
  requireEvidence(Number.isFinite(volts), 'OUT 无有效电压');
  assert.equal(volts.toFixed(3), expectedV);
  return { volts };
}

async function timed(spec, input, resource) {
  const { prepare, replay } = await import('./legacy.mjs');
  await prepare(spec.engine, resource);
  const circuit = input('circuits/' + spec.circuit + '.json');
  let makePeer;
  if (spec.address) {
    input('wire/receiver.mjs', false);
    const { receiver } = await import('../../examples/baseline/wire/receiver.mjs');
    makePeer = () => receiver(Number(spec.address));
  }
  const whole = await replay(spec, circuit, resource, makePeer?.(), 1);
  if (spec.reject) return whole;
  const split = await replay(spec, circuit, resource, makePeer?.(), 4);
  compare(spec, whole, split);
  return { whole, split };
}

function problem(id, error) {
  const missing = error instanceof Unverified || error.code === 'ERR_MODULE_NOT_FOUND';
  return { id, status: missing ? 'unverified' : 'fail', reason: error.message };
}

async function run() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(new URL('versions.json', inputs)));
  } catch {
    throw new Unverified('缺少或无法解析 versions.json');
  }
  const resource = file => new Uint8Array(checked(lab, manifest.resources, file));
  const input = (file, json = true) => {
    const data = checked(inputs, manifest.inputs, file);
    if (json) return JSON.parse(data);
  };
  // Report source drift separately. A migrated implementation can use the same fixed inputs.
  const changedSources = Object.keys(manifest.sources).filter(file => {
    try { checked(root, manifest.sources, file); return false; }
    catch { return true; }
  });
  const results = [];
  for (const group of ['divider', 'button', 'thermal', 'faults', 'wire']) {
    try {
      const { cases, ...common } = input(group + '/cases.json');
      requireEvidence(cases.length, '缺少实验');
      for (const scenario of cases) {
        const spec = { ...common, ...scenario };
        try {
          const details = group === 'divider' ? await divider(spec) : await timed(spec, input, resource);
          // A dead sensor can look just like an open bus. Require the positive control on this build.
          if (group === 'faults') {
            requireEvidence(results.some(row => row.id === 'thermal-hysteresis' && row.status === 'pass'),
              '同一模型的正常温控对照未通过，无法归因于接线故障');
          }
          results.push({ id: spec.id, status: 'pass', ...details });
        } catch (error) {
          results.push(problem(spec.id, error));
        }
      }
    } catch (error) {
      results.push(problem(group, error));
    }
  }
  return { version: manifest.name, changedSources, results };
}

const report = await run().catch(error => ({ results: [problem('baseline', error)] }));
const statuses = report.results.map(row => row.status);
report.status = statuses.includes('fail') ? 'fail' : statuses.includes('unverified') ? 'unverified' : 'pass';
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  if (report.changedSources?.length) console.warn('参考源码有变化', report.changedSources);
  for (const row of report.results) {
    const detail = row.whole ? row.whole.length + ' 个观测点一致'
      : row.rejected ? '启动已拒绝 · ' + row.rejected : row.reason ?? row.volts.toFixed(3) + ' V';
    console.log(row.status, row.id, detail);
  }
}
process.exitCode = { pass: 0, fail: 1, unverified: 2 }[report.status];
