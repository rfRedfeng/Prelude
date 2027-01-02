import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runEda } from '../../cli/eda.mjs';
import { main } from '../../cli/cosim.mjs';
import { modules } from '../../core/analysis/capture.ts';
import { plantProfiles, plantRanges } from '../../core/plants/index.ts';
import { connect, temporary } from './client.mjs';

test('MCP 工具声明的分析模块、实验参数与核心登记一致', async t => {
  const dir = temporary(t);
  const { send } = await connect(t, dir, { eda: true, env: { LCEDA_PRO_EXE: join(dir, 'no-host') } });
  const { result } = await send('tools/list');
  const tool = result.tools.find(t => t.name === 'cosim_analysis');
  const choices = tool.inputSchema.properties.analysis.oneOf;
  const configure = choices.find(t => t.properties.op.enum.includes('configure')).properties;
  assert.deepEqual(new Set(configure.modules.items.enum), new Set(modules));
  assert.deepEqual(configure.plant.properties.kind.enum, plantProfiles.map(p => p.kind));
  assert.equal(configure.plant.properties.unit.maxLength, 16);
  for (const [key, range] of Object.entries(plantRanges)) {
    const { minimum, maximum } = configure.plant.properties[key];
    assert.deepEqual([minimum, maximum], range, key);
  }
});

test('analysis CLI 与 MCP 通过 v2 共享运行标识，报告只由 CLI 本地另存', {
  skip: process.platform === 'win32',
}, async t => {
  const dir = temporary(t);
  const host = join(dir, 'stub');
  writeFileSync(host, `#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    call = json.loads(line)
    if 'id' not in call:
        continue
    result = {}
    if call['method'] == 'tools/call':
        invoke = call['params']['arguments']
        assert invoke['path'] == 'invoke' and invoke['input']['session'] == 'S'
        q = invoke['input']['args']
        assert q['protocolVersion'] == 2 and q['method'] == 'analysis'
        p = q['params']
        assert set(p) == {'frame', 'runId', 'analysis'}
        assert p['frame'] == 'F' and p['runId'] == 'R'
        payload = p['analysis']
        data = {**p, 'origin': q['origin']}
        if payload['op'] == 'export':
            data.update(format=payload['format'], content='时间,电流\\n1,0.4\\n')
        reply = {'ok': True, 'protocolVersion': 2, 'id': q['id'], 'data': data}
        result = {'structuredContent': {'ok': True, 'path': 'invoke', 'data': reply}}
    print(json.dumps({'id': call['id'], 'result': result}), flush=True)
`, { mode: 0o700 });
  const env = { ...process.env, LCEDA_PRO_EXE: host };
  const { call } = await connect(t, dir, { eda: true, env });
  const scope = { session: 'S', frame: 'F', runId: 'R' };
  const analysis = { op: 'sweep', ref: 'EL1', name: 'value', values: [20, 50, 20], dwellUs: 2500 };
  const result = await call('cosim_analysis', { ...scope, analysis });
  const previous = process.env.LCEDA_PRO_EXE;
  process.env.LCEDA_PRO_EXE = host;
  t.after(() => {
    if (previous === undefined) delete process.env.LCEDA_PRO_EXE;
    else process.env.LCEDA_PRO_EXE = previous;
  });
  const cli = args => main(['eda', 'analysis', ...args]);
  const args = ['--session', 'S', '--frame', 'F', '--runId', 'R', '--analysis'];
  const live = await cli([...args, JSON.stringify(analysis)]);
  assert.equal(result.origin, 'mcp');
  assert.equal(live.origin, 'cli');
  assert.deepEqual(live, { ...result, origin: 'cli' });
  const model = { kind:'firstOrder', gain:120, offset:-10, unit:'kPa', tauS:0.125, target:90, mode:'pi' };
  const configure = { op:'configure', modules:['plant'], net:'OUT', plant:model };
  for (const req of [configure, { op:'plant', plant:{ tauS:0.1, gain:75, unit:'kPa' } }]) {
    const reply = await call('cosim_analysis', { ...scope, analysis:req });
    assert.deepEqual(reply.analysis, req);
    assert.deepEqual(await cli([...args, JSON.stringify(req)]), { ...reply, origin:'cli' });
  }
  for (const patch of [{unit:'<b>'}, {unit:'=1'}, {unit:'kPa\n'}, {unit:'X'.repeat(17)}, {tauS:0},
    {kind:'motor',unit:'kPa'}, {kind:'led',target:-1}]) {
    const bad = { op:'plant', plant:patch };
    await assert.rejects(cli([...args, JSON.stringify(bad)]), {code:'eda_error'});
  }
  const file = join(dir, 'report.csv');
  const exp = { op: 'export', format: 'csv' };
  const report = await call('cosim_analysis', { ...scope, analysis: exp });
  const saveArgs = ['--json', JSON.stringify({ ...scope, analysis: exp }), '--out', file];
  assert.deepEqual(await cli(saveArgs), { file, format: 'csv', bytes: Buffer.byteLength(report.content) });
  assert.equal(readFileSync(file, 'utf8'), report.content);
  writeFileSync(file, 'existing');
  await assert.rejects(cli(saveArgs), { code: 'invalid_file' });
  assert.equal(readFileSync(file, 'utf8'), 'existing');
});

test('analysis 不能把控制命令当文件，拒绝无效报告、无效 JSON 或重复输出参数', async t => {
  const dir = temporary(t);
  const output = join(dir, 'report.csv');
  const noConnect = { openEditor() { assert.fail('参数无效时不应建立连接'); } };
  for (const args of [
    ['--analysis', '{"op":"state"}', '--out', output],
    ['--analysis', '{"op":"export","format":"html"}', '--out', output],
    ['--analysis', '{"op":"export","format":"csv"}', '--out'],
    ['--analysis', '{"op":"export","format":"csv"}', '--out', output, '--out', output],
  ]) await assert.rejects(runEda('analysis', args, noConnect), { code: 'argument' });
  await assert.rejects(runEda('analysis', ['--analysis', '{'], noConnect), { code: 'invalid_json' });
  const editor = { tools: [{ name: 'cosim_analysis' }], request: async () => ({
    result: { structuredContent: { format: 'html', content: 'not csv' } },
  }), close() {} };
  await assert.rejects(runEda('analysis', ['--analysis', '{"op":"export","format":"csv"}', '--out', output],
    { openEditor: () => editor }), { code: 'eda_error' });
});
