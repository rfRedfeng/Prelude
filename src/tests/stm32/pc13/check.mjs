import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, json, sameEvidence } from '../../parity/client.mjs';

test('F103 · 内部上拉、低电平点灯、换阻、松开与按键错接', async t => {
  const dir = process.argv[2];
  const cli = JSON.parse(readFileSync(join(dir, 'cli.json')));
  assert.equal(cli.status, 'pass');
  assert.ok(cli.stopped);
  assert.deepEqual(cli.evidence.samples.map(s => s.timeUs), [40, 80, 120, 160]);
  for (const { timeUs, controllers, currentsMA } of cli.evidence.samples) {
    const input = controllers.U1.ports[0], sink = controllers.U1.ports[45];
    assert.equal(input.drive, null);
    assert.equal(sink.drive, input.level ? null : 0);
    assert.equal(sink.level, input.level);
    assert.ok(input.level ? sink.ma === 0 : sink.ma < -currentsMA.D1 && sink.ma > -1);
    t.diagnostic(timeUs + ' µs · PA0 ' + Number(input.level) + ' · PC13 ' + Number(sink.level)
      + ' · D1 ' + currentsMA.D1.toFixed(3) + ' mA · PC13 ' + sink.ma.toFixed(3) + ' mA');
  }
  const data = Object.fromEntries(['circuit', 'assets', 'case'].map(k => [k, json('tests/stm32/pc13/' + k + '.json')]));
  const { call } = await connect(t, dir);
  const { runId } = await call('cosim_verify', data);
  sameEvidence(await call('cosim_report', { runId }), cli);
  data.circuit.parts.find(p => p.uid === 'SW1').terminals.B = 'BROKEN';
  const bad = await call('cosim_verify', { ...data, previousRunId: runId });
  assert.equal(bad.status, 'fail');
  const { timeUs, network, io, actual } = bad.firstDifference;
  assert.deepEqual([timeUs, network, io, actual], [80, 'KEY', 0, true]);
});
