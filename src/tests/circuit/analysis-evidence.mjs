// CI runs this after the F429 build. Re-run the same experiment twice with
// separate firmware instances to keep controller state out of the comparison.
import { compareBuck } from '../f429/analysis-demo.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw Error('请指定仿真报告输出目录');
const files = await compareBuck();
const report = JSON.parse(files.json);
for (const run of [report,report.baseline]) {
  const {summary:s,points} = run;
  assert.ok(points.length > 500 && !s.clipped);
  assert.ok(s.pid.seq && s.pid.seq === s.pid.ack);
  assert.deepEqual(s.sweep.map(row=>row.value),[1,6,0]);
  assert.ok(s.sweep[0].min < 2.45 && s.sweep[1].max > 2.55);
  assert.ok(Math.abs(s.latest.v-2.5)<.05);
}
assert.notEqual(report.summary.pid.kd,report.baseline.summary.pid.kd);
await mkdir(dir,{recursive:true});
for (const [type,content] of Object.entries(files)) await writeFile(join(dir,'report.'+type),content);
