import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareBuck } from './analysis-demo.mjs';

test('F429 工作台 · 固件应答、普通原图阶跃、同工况复验与停机后导出', async () => {
  const files = await compareBuck(async ({ctx,pending,applied,command,kd}) => {
    assert.equal(pending.pid.seq,1);
    assert.equal(pending.pid.ack,0);
    assert.equal(applied.pid.ack,1);
    assert.equal(applied.pid.kd,kd);
    assert.equal(applied.mcu,'U1');
    assert.equal(ctx.sim.cpu.pidStatus().kd,kd);
    const before = ctx.sim.cpu.cycles();
    await assert.rejects(command({op:'pid',ref:'U1',target:2.5,kp:.25,ki:0,kd:100}), /PID/);
    await assert.rejects(command({op:'sweep',ref:'J1',name:'volts',values:[5,-1],dwellUs:10}), /范围/);
    assert.equal(ctx.sim.cpu.cycles(),before);
    assert.equal(ctx.sim.engine.power('J1').volts,6);
    assert.equal(ctx.sim.cpu.pidStatus().seq,1);
  });
  const report = JSON.parse(files.json);
  for (const {summary:s,points} of [report,report.baseline]) {
    assert.ok(points.length > 700 && points.length <= 2048);
    assert.equal(s.count,points.length);
    assert.equal(s.clipped,false);
    assert.equal(s.firmware[0].name,'buck.bin');
    assert.deepEqual(s.sweep.map(a => [a.ref,a.value,a.startUs,a.endUs]), [
      ['EL1',1,7000,9500], ['J1',6,9500,13500], ['EL1',0,13500,16000],
    ]);
    assert.ok(s.events.some(e => e.ref === 'U1' && e.message.includes('确认') && e.us > 6000 && e.us < 6100));
    assert.ok(s.sweep[0].min < 2.4 && s.sweep[1].max > 2.6);
    assert.ok(s.sweep.every(a => Math.abs(a.v-2.5) <= .04));
    assert.ok(Math.abs(s.nodes.find(n => n.net === 'OUT').v - points.at(-1).v) < 1e-6);
    assert.ok(Math.abs(s.branches.find(b => b.ref === 'R5').ma - points.at(-1).ma) < 1e-6);
    assert.equal(s.response.state,'in-band');
    assert.equal(s.pwm.hz,40000);
    assert.equal(s.pid.ack,s.pid.seq);
    assert.ok(files.html.includes(s.runId));
    assert.ok(files.csv.includes(s.runId));
  }
  assert.equal(report.summary.pid.kd,1.5);
  assert.equal(report.baseline.summary.pid.kd,1);
  assert.ok(report.summary.sweep[0].min > report.baseline.summary.sweep[0].min + .005);
  assert.ok(report.summary.sweep[1].max < report.baseline.summary.sweep[1].max - .01);
});
