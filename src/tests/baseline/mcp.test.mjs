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
  const extra = after.get('cosim_page_debug');
  assert.deepEqual(extra.inputSchema.properties.op.enum, ['inspect', 'step', 'runToPC']);
  after.delete('cosim_page_debug');
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  for (let [name, tool] of before) {
    // Keep the baseline schemas intact while checking the two clock owners.
    tool = { ...tool, description: tool.description
      .replace('hostActive 表示顶部会话', 'hostActive 表示图页会话，hostClock.control 区分 prelude 和 eda')
      .replace('顶部会话', '图页会话').replace('由顶部停止', '由当前控制方停止')
      .replace('由顶部控制', '表示图页联算，control=prelude 由主控或菜单启停，control=eda 跟随宿主启停')
      .replace('课堂页', '示例页').replace('课堂页需启用支持独立搭建的本地集成版。', '') };
    if (name === 'cosim_firmware') {
      tool = structuredClone(tool);
      tool.description = tool.description.replace('example=thermal', 'example=thermal、pwm、displays 或 buses');
      tool.inputSchema.properties.example.enum.push('pwm', 'displays', 'buses');
    }
    if (name === 'cosim_result') {
      // The optional SRAM read leaves the original required fields unchanged.
      tool = structuredClone(tool);
      tool.description += '支持 SRAM 读回的主控可用 memory 按 ref 指定，最多 128 字节。';
      tool.inputSchema.properties.memory = {
        type: 'object', additionalProperties: false, required: ['ref', 'address', 'bytes'],
        properties: {
          ref: { type: 'string', minLength: 1 },
          address: { type: 'integer', minimum: 0x20000000, maximum: 0x2002ffff },
          bytes: { type: 'integer', minimum: 1, maximum: 128 },
        },
      };
    }
    assert.deepEqual(after.get(name), tool, `${name} 的说明或输入契约已变化，请核对 K01 快照`);
  }
}

function run(flag, stdin = 'ignore') {
  // Both catalog paths must work without a client. Never use an installed host.
  const host = join(fileURLToPath(import.meta.url), 'not-a-host');
  const result = spawnSync('python3', ['-E', '-B', '-S', 'server.py', flag], {
    cwd: bridge,
    env: { ...process.env, LCEDA_PRO_EXE: host },
    encoding: 'utf8',
    timeout: 10000,
    stdio: [stdin, 'pipe', 'pipe'],
  });
  if (result.error?.code === 'ENOENT') assert.fail('未验证，找不到 python3 或图页适配器 目录');
  if (result.error) assert.fail(`未验证，图页适配器 ${flag} 无法完成，${result.error.code}`);
  assert.equal(result.status, 0, `图页适配器 ${flag} 执行失败，请单独检查 server.py`);
  return result.stdout;
}

test('K01 图页适配器 保留原 16 个工具，增加图页调试与可选 SRAM 读回', () => {
  compare(JSON.parse(run('--list')));
});

test('K01 stdio 协商后 tools/list 提供同一份输入契约，无需 EDA', t => {
  const requests = [
    { id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'baseline', version: '1' },
    } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
  ];
  const input = requests.map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join('');
  // Use a regular file so EOF is deterministic even when sandboxed pipes are restricted.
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
