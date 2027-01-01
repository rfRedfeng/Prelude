import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../../cli/cosim.mjs';
import { capabilities, diagnostic, execute, load, validate } from '../../cli/index.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const files = {
  circuit: join(repo, 'core/circuit/examples/button.json'),
  assets: join(repo, 'examples/headless/button.assets.json'),
  case: join(repo, 'examples/headless/button.case.json'),
};
const data = await load(files);
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cosim-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('查询装配的能力，预检固件和实例，按绝对时刻观察按键及换阻', async () => {
  const caps = capabilities();
  assert.equal(caps.offline, true);
  assert.deepEqual(caps.solver, { id: 'nodal', version: 1 });
  assert.deepEqual(caps.engines.find(e => e.id === 'stm32f1.hsi8').errorInterrupts, [32]);
  assert.ok(caps.engines.some(e => e.id === 'stm32f1.hsi8' && e.assets.includes('stm32f103.wasm')));
  assert.equal(caps.devices.find(d => d.id === data.circuit.parts.find(p => p.uid === 'U1').profile).target, 'stm32f103c8');
  const result = await main(['validate', '--circuit', files.circuit, '--assets', files.assets]);
  assert.deepEqual(result.engines, { U1: 'stm32f1.hsi8' });
  const run = await main(['run', '--assets', files.assets, '--case', files.case, '--circuit', files.circuit]);
  assert.equal(run.stopped, true);
  assert.deepEqual(run.samples.map(s => s.timeUs), [40, 80, 120, 160]);
  assert.deepEqual(run.samples.map(s => s.controllers.U1.ports[5].level), [false, true, true, false]);
  const mA = run.samples.map(s => s.currentsMA.D1);
  assert.equal(mA[0], 0);
  assert.ok(mA[1] > 3.5 && mA[1] < 3.53);
  assert.ok(mA[2] > 1.2 && mA[2] < 1.3);
  assert.equal(mA[3], 0);
});

test('缺文件、损坏摘要、未声明资源、错目标和重复主控均拒绝', async t => {
  await assert.rejects(validate(data, { root: temp(t) }), { code: 'missing_asset' });
  const wrongDigest = structuredClone(data);
  wrongDigest.assets.resources[0].sha256 = '0'.repeat(64);
  await assert.rejects(validate(wrongDigest), { code: 'asset_integrity' });
  const noEngine = structuredClone(data);
  noEngine.assets.resources.pop();
  await assert.rejects(validate(noEngine), { code: 'missing_asset' });
  const wrongTarget = structuredClone(data);
  wrongTarget.assets.firmware[0].target = 'wrong';
  await assert.rejects(validate(wrongTarget), /目标不匹配/);
  const duplicate = structuredClone(data);
  duplicate.assets.firmware.push(duplicate.assets.firmware[0]);
  await assert.rejects(validate(duplicate), /重复主控/);
});

test('拒绝目录穿越、附加加载脚本、文件链接与子目录链接', async t => {
  const dir = temp(t);
  const root = join(dir, 'assets');
  mkdirSync(root);
  for (const id of ['../button.bin', 'https://example.invalid/file.bin', '/outside.bin', 'hook.mjs']) {
    const altered = structuredClone(data);
    altered.assets.resources[0].id = id;
    await assert.rejects(validate(altered, { root }), { code: 'format' });
  }
  const injected = structuredClone(data);
  injected.assets.resources[0].path = '../outside.bin';
  await assert.rejects(validate(injected, { root }), { code: 'format' });
  const program = join(dir, 'button.bin');
  copyFileSync(join(repo, 'lab/stm32-f1/button.bin'), program);
  symlinkSync(program, join(root, 'button.bin'));
  await assert.rejects(validate(data, { root }), { code: 'unsafe_asset' });
  rmSync(join(root, 'button.bin'));
  copyFileSync(program, join(root, 'button.bin'));
  symlinkSync(join(repo, 'lab/stm32-f1/hal'), join(root, 'hal'), 'dir');
  await assert.rejects(validate(data, { root }), { code: 'unsafe_asset' });
});

test('命令参数、JSON 和输入类型错误具有明确位置', async t => {
  for (const flags of [
    ['validate', '--assets'], ['validate', '--assets', 'x', '--assets', 'y'],
    ['run', '--assets', 'x'], ['run', '--module', 'file.mjs'],
  ]) await assert.rejects(main(flags), { code: 'argument' });
  const file = join(temp(t), 'case.json');
  writeFileSync(file, '{');
  await assert.rejects(load({ ...files, case: file }), { code: 'invalid_json', path: 'case' });
  const bad = structuredClone(data);
  bad.case.steps[0].inputs[0].value = {};
  await assert.rejects(execute(bad), error => diagnostic(error).path === 'case.steps[0].inputs[0].value');
  bad.case.steps[0].us = -1;
  await assert.rejects(execute(bad), { code: 'time', path: 'case.steps[0].us' });
  bad.case.steps = [];
  await assert.rejects(execute(bad), { code: 'format' });
});

test('输入无效、取消与停机失败都不能返回成功，记录器只释放一次', async () => {
  let stops = 0;
  const sessionOptions = { recorder: { observe() {}, stop() { stops++; } } };
  const bad = structuredClone(data);
  bad.case.steps[0].inputs[0].uid = 'absent';
  await assert.rejects(execute(bad, { sessionOptions }), { code: 'invalid_input' });
  assert.equal(stops, 1);
  await assert.rejects(execute(data, { sessionOptions, budget: { cancelled: () => true } }), /取消/);
  assert.equal(stops, 2);
  sessionOptions.recorder.stop = () => { throw Error('release failed'); };
  await assert.rejects(execute(data, { sessionOptions }), /release failed/);
});

test('cosim eda 子命令复用图页适配器（origin=cli），支持暂停继续停止且断联不降级离线', { skip: process.platform === 'win32' }, async t => {
  const dir = temp(t);
  const host = join(dir, 'eda');
  writeFileSync(host, `#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    q = json.loads(line)
    if 'id' not in q: continue
    result = {}
    if q['method'] == 'tools/call':
        cmd = q['params']['arguments']
        if cmd['path'] == 'invoke':
            a = cmd['input']['args']
            assert a['protocolVersion'] == 2
            assert a['origin'] == 'cli'
            p = a['params']
            data = {'ok': True, 'protocolVersion': 2, 'id': a['id'], 'data': {
                'method': a['method'], 'runId': p.get('runId', 'run-1'), 'frame': p.get('frame'), 'origin': a['origin'],
            }}
        else:
            data = [{'session': 'S'}]
        result = {'structuredContent': {'ok': True, 'path': cmd['path'], 'data': data}}
    print(json.dumps({'id': q['id'], 'result': result}), flush=True)
`, { mode: 0o700 });
  const prev = process.env.LCEDA_PRO_EXE;
  process.env.LCEDA_PRO_EXE = host;
  t.after(() => {
    if (prev === undefined) delete process.env.LCEDA_PRO_EXE;
    else process.env.LCEDA_PRO_EXE = prev;
  });
  const started = await main(['eda', 'start', '--session', 'S', '--frame', 'F', '--paused', 'true']);
  assert.deepEqual(started, { method: 'start', runId: 'run-1', frame: 'F', origin: 'cli' });
  const paused = await main(['eda', 'pause', '--session', 'S', '--frame', 'F', '--runId', 'run-1']);
  assert.equal(paused.method, 'pause');
  const stopped = await main(['eda', 'stop', '--session', 'S', '--frame', 'F', '--runId', 'run-1']);
  assert.equal(stopped.runId, 'run-1');
  process.env.LCEDA_PRO_EXE = join(dir, 'missing-host');
  await assert.rejects(main(['eda', 'status', '--session', 'S']), { code: 'eda_error' });
  await assert.rejects(main(['eda', 'unknown-cmd']), { code: 'argument' });
});

test('旧转换命令在连接编辑器前拒绝执行', async () => {
  const { runEda } = await import('../../cli/eda.mjs');
  let connected = false;
  await assert.rejects(runEda('convert', [], { openEditor() { connected = true; } }), /未知原理图命令/);
  assert.equal(connected, false);
});
