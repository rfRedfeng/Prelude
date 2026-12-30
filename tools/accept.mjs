// Run the same firmware and checks twice: wired normally, then one open pin per control.
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtemp, copyFile, rm, glob, mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { verify } from '../src/verification/index.mjs';
import { i2cSensors, pinSensors, storageModules } from '../src/core/devices/catalogue.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const required = [...i2cSensors, ...pinSensors, ...storageModules].map(m => m.definition.id);

export function matchesFault(report, expect) {
  const diff = report.firstDifference;
  if (!expect || typeof expect !== 'object' || !diff || diff.status !== 'fail') return false;
  const location = ['address', 'io', 'irq', 'field', 'path', 'name', 'row', 'x', 'y'].filter(k => diff[k] !== undefined);
  return report.status === 'fail' && report.stopped === true &&
    ['timeUs', 'kind', 'uid', 'actual', ...location].every(key => Object.hasOwn(expect, key)) &&
    Object.entries(expect).every(([key, value]) => Object.hasOwn(diff, key) && isDeepStrictEqual(diff[key], value));
}

export async function runSuite(path, resources) {
  const config = await json(path);
  if (!Array.isArray(config.disconnect) || !config.disconnect.length)
    throw Error('至少需要一组单引脚断线对照');
  if (!/^[a-zA-Z0-9_.-]+[.]json$/.test(config.assets)) throw Error('资源清单须为文件名');
  const data = {
    circuit: await json(resolve(dirname(path), config.circuit)),
    case: await json(resolve(dirname(path), config.case)),
    assets: await json(resolve(resources, config.assets)),
  };
  if (!data.assets.firmware?.length) throw Error('未指定固件绑定');
  const options = { root: resources, origin: 'ci' };
  const result = await verify(data, options);
  const normal = result.status === 'pass' && result.stopped === true && result.steps.length > 0 &&
    result.steps.every(s => s.checks.length > 0 && s.checks.every(c => c.status === 'pass'));
  const suite = {
    status: normal ? 'pass' : result.status === 'unverified' ? 'unverified' : 'fail',
    hashes: result.hashes, evidenceHash: result.evidenceHash,
    firmware: data.assets.firmware, resources: data.assets.resources, steps: result.steps.length, stopped: result.stopped,
    error: result.error, firstDifference: result.firstDifference, controls: [],
  };
  if (!normal) return suite;
  for (const { uid, pin, expect } of config.disconnect) {
    const circuit = structuredClone(data.circuit);
    const part = circuit.parts.find(p => p.uid === uid);
    if (!part || !Object.hasOwn(part.terminals, pin) || !part.terminals[pin])
      throw Error('找不到已接线端子 ' + uid + '.' + pin);
    part.terminals[pin] = null;
    const broken = await verify({ ...data, circuit }, options);
    const ok = matchesFault(broken, expect);
    suite.controls.push({ uid, pin, profile: part.profile, ok, expect, status: broken.status,
      firstDifference: broken.firstDifference, error: broken.error, evidenceHash: broken.evidenceHash });
    if (broken.status === 'unverified') suite.status = 'unverified';
    else if (!ok && suite.status === 'pass') suite.status = 'fail';
  }
  return suite;
}

// A freshly built suite must never resolve a previous suite's firmware.
async function buildAndRun(path, resources) {
  const dir = await mkdtemp(join(tmpdir(), 'prelude-suite-'));
  try {
    for (const engine of ['stm32f103.wasm', 'stm32f429.wasm'])
      await copyFile(join(resources, engine), join(dir, engine));
    execFileSync('bash', [join(dirname(path), 'build.sh'), dir], {
      cwd: join(root, 'src'), stdio: 'inherit', env: { ...process.env, F103_WASM: join(dir, 'stm32f103.wasm') },
    });
    return await runSuite(path, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function uncovered(suites, profiles = required) {
  const covered = new Set(suites.flatMap(s => s.controls.filter(c => c.ok).map(c => c.profile)));
  return profiles.filter(id => !covered.has(id));
}

async function main() {
  const { values } = parseArgs({ options: {
    build: { type: 'boolean' }, suite: { type: 'string' }, resources: { type: 'string' }, out: { type: 'string' },
  } });
  const resources = resolve(values.resources ?? join(root, 'src/lab/stm32-f4'));
  const paths = new Set();
  if (values.suite) paths.add(resolve(values.suite));
  else {
    // Removing just the registration must not silently disable an existing test.
    for await (const file of glob('src/examples/**/{acceptance,check.case}.json', { cwd: root }))
      paths.add(join(root, dirname(file), 'acceptance.json'));
  }
  const suites = [];
  for (const path of [...paths].sort()) {
    let result;
    try {
      result = await (values.build ? buildAndRun : runSuite)(path, resources);
    } catch (error) {
      result = { status: 'unverified', error: error.message, controls: [] };
    }
    const name = relative(root, path);
    suites.push({ name, ...result });
    console.log(result.status.toUpperCase(), name, result.steps ?? 0, 'steps');
    if (result.error || result.firstDifference) console.error(JSON.stringify(result.error ?? result.firstDifference));
    for (const control of result.controls) {
      console.log(control.ok ? 'OK' : 'MISMATCH', control.uid + '.' + control.pin,
        JSON.stringify(control.firstDifference ?? control.error ?? control.status));
    }
  }
  const missing = values.suite ? [] : uncovered(suites);
  const ok = suites.length > 0 && !missing.length && suites.every(s => s.status === 'pass');
  if (!suites.length) console.error('没有找到验收登记');
  if (missing.length) console.error('缺少断线验证的器件', missing.join(', '));
  const output = resolve(values.out ?? join(root, 'out/acceptance/report.json'));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ ok, suites, missing }, null, 2) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    const counts = suites.map(s => s.name.replace(/[^a-zA-Z0-9._/-]/g, '_') + ' · ' + s.status + ' · ' + (s.steps ?? 0) + ' steps · ' +
      s.controls.filter(c => c.ok).length + '/' + s.controls.length + ' controls');
    await appendFile(process.env.GITHUB_STEP_SUMMARY, ['## Firmware & sensors', ...counts.map(c => '- ' + c),
      '- Uncovered profiles: ' + missing.length, ''].join('\n'));
  }
  console.log(ok ? 'PASS' : 'NOT PASSED', output);
  if (!ok) process.exitCode = suites.some(s => s.status === 'unverified') ? 2 : 1;
}
if (import.meta.main) await main();
