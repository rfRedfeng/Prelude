import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const json = path => JSON.parse(readFileSync(join(root, path)));

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cosim-stdio-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(t, path, status, manifest, checks) {
  const file = join(temporary(t), 'result.json');
  const fd = openSync(file, 'w');
  try {
    const run = spawnSync(process.execPath, ['cli/cosim.mjs', 'verify', '--circuit', path,
      '--assets', manifest, '--case', checks], { cwd: root, timeout: 15000, stdio: ['ignore', fd, 'inherit'] });
    assert.ifError(run.error);
    assert.equal(run.status, status);
  } finally { closeSync(fd); }
  return JSON.parse(readFileSync(file));
}

function sameEvidence(report, command) {
  for (const field of ['status', 'hashes', 'steps', 'evidence', 'firstDifference', 'evidenceHash', 'stopped'])
    assert.deepEqual(report[field], command[field]);
}

async function connect(t, resources, { eda = false, env = {} } = {}) {
  const args = [join(root, 'tools/cosim-mcp/server.mjs')];
  if (eda) args.push('--eda');
  if (resources) args.push('--resources', resources);
  const child = spawn(process.execPath, args, { cwd: tmpdir(), env: { ...process.env, ...env }, timeout: 25000, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
    assert.ok((await lines.next()).done, 'stdout 出现额外输出');
  });
  async function raw(line) {
    child.stdin.write(line + '\n');
    const reply = await lines.next();
    assert.ok(!reply.done, '子进程未回复');
    return JSON.parse(reply.value);
  }
  let id = 0;
  async function send(method, params = {}) {
    const reply = await raw(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }));
    assert.equal(reply.id, id);
    assert.equal(reply.jsonrpc, '2.0');
    return reply;
  }
  const { result } = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'test', version: '1' } });
  assert.equal(result.protocolVersion, '2025-06-18');
  assert.ok(result.capabilities.tools);
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  async function call(name, args, errorCode) {
    const { result, error } = await send('tools/call', { name, arguments: args });
    assert.equal(error, undefined);
    assert.equal(result.isError, !!errorCode, JSON.stringify(result.structuredContent.error));
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    if (errorCode) assert.equal(result.structuredContent.error.code, errorCode);
    return result.structuredContent;
  }
  return { call, raw, send, init: result };
}

export { root, json, temporary, cli, sameEvidence, connect };
