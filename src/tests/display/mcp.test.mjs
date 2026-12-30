import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, json, root } from '../parity/client.mjs';
import { verify } from '../../verification/index.mjs';

test('双屏显式判据经独立 MCP 执行，完整帧和证据摘要与本地一致', async t => {
  const dir = join(root, 'lab/display');
  if (!existsSync(join(dir, 'screens.assets.json'))) return t.skip('先运行 bash examples/display/build.sh');
  const input = { circuit: json('examples/display/circuit.json'),
    assets: json('lab/display/screens.assets.json'), case: json('examples/display/verify.json') };
  const reference = await verify(input, { root: dir });
  const { call } = await connect(t, dir);
  const { devices } = await call('cosim_capabilities');
  for (const part of input.circuit.parts.filter(p => ['U2', 'U3'].includes(p.uid)))
    assert.ok(devices.some(d => d.id === part.profile && d.category === 'display'));
  const summary = await call('cosim_verify', input);
  assert.equal(summary.status, 'pass', JSON.stringify(summary.firstDifference ?? summary.error));
  const result = await call('cosim_report', { runId: summary.runId });
  assert.equal(result.stopped, true);
  assert.equal(result.evidenceHash, reference.evidenceHash);
  const frames = result.evidence.samples[2].displays;
  assert.equal(frames.length, 2);
  assert.deepEqual(frames, reference.evidence.samples[2].displays);
  assert.equal(frames.find(f => f.uid === 'U3').lines[1], 'PA0 HIGH   #0001');
});
