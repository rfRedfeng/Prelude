import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const manifest = new URL('../../examples/baseline/mcp-tools.json', import.meta.url);
const expected = JSON.parse(readFileSync(manifest, 'utf8'));
const bridge = new URL('../../tools/eda-cosim-mcp/', import.meta.url);

const V2_ADDED = [
  'cosim_analysis',
  'cosim_page_debug',
  'cosim_pause',
  'cosim_resume',
  'cosim_cancel_upload',
  'cosim_close_page',
  'cosim_sheet_preview',
  'cosim_sheet_apply',
];

function catalog({ tools }) {
  assert.ok(Array.isArray(tools));
  const index = new Map();
  for (const tool of tools) {
    assert.match(tool.name, /^cosim_[a-z_]+$/);
    assert.ok(!index.has(tool.name), `工具重名 ${tool.name}`);
    index.set(tool.name, tool);
  }
  return index;
}

function compare(actual) {
  const before = catalog(expected);
  const after = catalog(actual);
  assert.equal(before.size, 16);
  assert.ok(before.delete('cosim_convert'));
  assert.equal(after.has('cosim_convert'), false);
  assert.equal(after.size, before.size + V2_ADDED.length);
  for (const name of V2_ADDED) {
    assert.ok(after.has(name), `缺少 v2 工具 ${name}`);
    assert.equal(after.get(name).inputSchema.additionalProperties, false);
  }
  assert.deepEqual(after.get('cosim_page_debug').inputSchema.properties.op.enum, ['inspect', 'step', 'runToPC']);
  assert.deepEqual(after.get('cosim_analysis').inputSchema.required, ['session', 'frame', 'runId', 'analysis']);
  assert.deepEqual(after.get('cosim_sheet_preview').inputSchema.required, ['session', 'frame', 'ops']);
  assert.deepEqual(after.get('cosim_sheet_apply').inputSchema.required, ['session', 'frame', 'sheetVersion', 'ops']);
  assert.equal(after.get('cosim_start').inputSchema.properties.paused.type, 'boolean');
  for (const [name, tool] of after) {
    assert.equal(tool.inputSchema.additionalProperties, false, `${name} 应拒绝未知字段`);
    assert.ok(typeof tool.description === 'string' && tool.description.length > 0);
    assert.doesNotMatch(tool.description, /独立验收时钟/, `${name} 不应保留独立验收时钟描述`);
  }
  for (const name of before.keys()) {
    assert.ok(after.has(name), `原工具 ${name} 不应丢失`);
  }
}

function run(flag, stdin = 'ignore') {
  const host = join(fileURLToPath(import.meta.url), 'not-a-host');
  const result = spawnSync('python3', ['-E', '-B', '-S', 'server.py', flag], {
    cwd: bridge,
    env: { ...process.env, LCEDA_PRO_EXE: host },
    encoding: 'utf8',
    timeout: 10000,
    stdio: [stdin, 'pipe', 'pipe'],
  });
  if (result.error?.code === 'ENOENT') assert.fail('未验证，找不到 python3 或图页适配器目录');
  if (result.error) assert.fail(`未验证，图页适配器 ${flag} 无法完成，${result.error.code}`);
  assert.equal(result.status, 0, `图页适配器 ${flag} 执行失败，请单独检查 server.py`);
  return result.stdout;
}

test('K01 图页适配器 v2 移除旧转换命令并核对 23 个原理图工具', () => {
  compare(JSON.parse(run('--list')));
});

test('K01 stdio 协商后 tools/list 提供同一份 v2 输入契约，无需 EDA', t => {
  const requests = [
    { id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'baseline', version: '1' },
    } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
  ];
  const input = requests.map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join('');
  const dir = mkdtempSync(join(tmpdir(), 'cosim-mcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'requests.jsonl');
  writeFileSync(path, input);
  const fd = openSync(path, 'r');
  let output;
  try {
    output = run('--stdio', fd);
  } finally {
    closeSync(fd);
  }
  const replies = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.deepEqual(replies.map(r => r.id), [1, 2]);
  assert.equal(replies[0].result.protocolVersion, requests[0].params.protocolVersion);
  assert.ok(replies[0].result.capabilities.tools);
  compare(replies[1].result);
});
