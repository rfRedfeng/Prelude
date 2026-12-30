import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { root } from './client.mjs';

const manifest = 'extension/extension.json', editor = 'tools/eda-cosim-mcp/server.py';
const independent = 'tools/cosim-mcp/server.mjs';

test('产品版本同步插件、CLI、Prelude MCP、图页适配器与示例固件，拒绝单端漂移且不改原文件', t => {
  const repo = mkdtempSync(join(tmpdir(), 'cosim-version-'));
  const cwd = join(repo, 'src');
  const sample = '../examples/01-Temperature-LED/firmware/version.txt';
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const target = path => join(cwd, path);
  for (const file of ['tools/version.py', 'cli/version.mjs', manifest, editor, independent, sample]) {
    mkdirSync(dirname(target(file)), { recursive: true });
    copyFileSync(join(root, file), target(file));
  }
  const run = action => spawnSync('python3', ['-B', 'tools/version.py', action], { cwd, encoding: 'utf8' });
  const read = path => readFileSync(target(path), 'utf8');
  const current = JSON.parse(read(manifest)).version;
  const init = run('show');
  assert.equal(init.status, 0, init.stderr);
  assert.equal(init.stdout.trim(), 'v' + current);
  const [major, minor, patch] = current.split('.').map(Number);
  const next = [major, minor, patch + 1].join('.');
  const bump = run('patch');
  assert.equal(bump.status, 0, bump.stderr);
  assert.equal(JSON.parse(read(manifest)).version, next);
  assert.ok(read('cli/version.mjs').includes("version = '" + next + "'"));
  assert.ok(read(editor).includes('VERSION = "' + next + '"'));
  assert.ok(read(independent).includes("const VERSION = '" + next + "';"));
  assert.equal(read(sample).trim(), 'v' + next);
  writeFileSync(target(sample), 'v' + current);
  const badFirmware = run('minor');
  assert.equal(badFirmware.status, 2);
  assert.match(badFirmware.stderr, /version\.txt/);
  assert.equal(JSON.parse(read(manifest)).version, next);
  writeFileSync(target(sample), 'v' + next);
  writeFileSync(target(independent), read(independent).replace("const VERSION = '" + next, "const VERSION = '" + current));
  const before = [manifest, editor, independent, sample].map(read);
  const rejected = run('minor');
  assert.equal(rejected.status, 2);
  assert.match(rejected.stderr, /server\.mjs/);
  assert.deepEqual([manifest, editor, independent, sample].map(read), before);
});
