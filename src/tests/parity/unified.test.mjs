import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, temporary } from './client.mjs';

const request = (method, params = {}) => ({ method, params });
const call = (name, args = {}) => request('tools/call', { name, arguments: args });
async function session(t, eda, commands, env) {
  const { init, send } = await connect(t, temporary(t), { eda, env });
  const replies = [{ result: init }];
  for (const { method, params } of commands) replies.push(await send(method, params));
  return replies;
}

test('Prelude MCP 在同一连接发现 34 个工具，图页错误不影响电路验收', async t => {
  const dir = temporary(t);
  const [init, list, prompts, prompt, invalid, offline, unavailable, caps] = await session(t, true,
    [request('tools/list'), request('prompts/list'), request('prompts/get', { name: 'cosim_thermal_led' }),
      call('cosim_status'), call('cosim_capabilities'), call('cosim_sessions'), call('cosim_capabilities')],
    { LCEDA_PRO_EXE: join(dir, 'no-editor') });
  assert.equal(init.result.serverInfo.name, 'prelude');
  assert.ok(init.result.capabilities.prompts);
  const names = new Set(list.result.tools.map(tool => tool.name));
  assert.equal(names.size, 34);
  assert.equal(names.has('cosim_convert'), false);
  for (const n of ['cosim_verify', 'cosim_debug_step', 'cosim_status', 'cosim_page_debug', 'cosim_analysis',
    'cosim_pause', 'cosim_resume', 'cosim_cancel_upload', 'cosim_close_page', 'cosim_sheet_preview', 'cosim_sheet_apply']) {
    assert.ok(names.has(n), `缺少工具 ${n}`);
  }
  assert.equal(prompts.result.prompts[0].name, 'cosim_thermal_led');
  assert.match(prompt.result.messages[0].content.text, /cosim_preflight/);
  assert.match(prompt.result.messages[0].content.text, /runId/);
  assert.equal(invalid.result.isError, true);
  assert.equal(unavailable.result.isError, true);
  assert.equal(offline.result.isError, false);
  assert.deepEqual(caps.result, offline.result);
});

test('未授予图页访问时，RPC 无法打开桌面权限', async t => {
  const [, list, denied] = await session(t, false, [request('tools/list'), call('cosim_sessions', { eda: true })],
    { PRELUDE_PYTHON: '/no-interpreter' });
  assert.equal(list.result.tools.length, 11);
  assert.ok(!list.result.tools.some(t => t.name === 'cosim_analysis'));
  assert.equal(denied.error.code, -32602);
});

test('复用模拟 EDA 会话，交替读取窗口、模型和图页状态（协议 v2）', { skip: process.platform === 'win32' }, async t => {
  const host = join(temporary(t), 'eda');
  writeFileSync(host, `#!/usr/bin/env python3
import json, os, sys
for line in sys.stdin:
    q = json.loads(line)
    if 'id' not in q: continue
    result = {}
    if q['method'] == 'tools/call':
        cmd = q['params']['arguments']
        data = [{'session': str(os.getpid())}]
        if cmd['path'] == 'invoke':
            a = cmd['input']['args']
            assert a['protocolVersion'] == 2
            data = {'ok': True, 'protocolVersion': 2, 'id': a['id'], 'data': {'frame': 'F', 'pid': str(os.getpid()), 'origin': a['origin']}}
        result = {'structuredContent': {'ok': True, 'path': cmd['path'], 'data': data}}
    print(json.dumps({'id': q['id'], 'result': result}), flush=True)
`, { mode: 0o700 });
  const [, sessions, caps, status] = await session(t, true,
    [call('cosim_sessions'), call('cosim_capabilities'), call('cosim_status', { session: 'S' })],
    { LCEDA_PRO_EXE: host });
  assert.equal(caps.result.isError, false);
  const [first] = JSON.parse(sessions.result.content[0].text);
  assert.deepEqual(status.result.structuredContent, { frame: 'F', pid: first.session, origin: 'mcp' });
});
