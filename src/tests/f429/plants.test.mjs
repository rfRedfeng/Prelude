import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Acquisition, prepare } from '../../extension/src/analysis/acquisition.ts';
import { makeSession } from './page.mjs';

test('F429 · PB1 加热 → SHT31 → I²C → 固件控制，断开 SDA 后无读数与调节', async t => {
  // Build outside the asset tree so running this test cannot swap a packaged image.
  const work = mkdtempSync(join(tmpdir(), 'prelude-heater-'));
  t.after(() => rmSync(work, { recursive:true, force:true }));
  execFileSync('bash', ['examples/f429/sensor/build.sh', work], {
    cwd:new URL('../../', import.meta.url), stdio:'inherit',
  });
  async function run(id) {
    const circuit = JSON.parse(readFileSync(join(work, id + '.circuit.json')));
    const page = await makeSession(circuit, pathToFileURL(work + '/'), 'sensor.bin');
    const { sim } = page;
    const sht31 = sim.sensorFor('U2');
    // PB1 high drives the heater. D1 is active low and indicates the hot state.
    const request = { modules:['plant'], net:'LIGHT1', negative:'GND', intervalUs:100,
      sensor:'U2', plant:{kind:'thermal',mode:'firmware',supplyV:3.3,capacityJPerC:0.02} };
    const analysis = new Acquisition(sim, prepare(sim,request,new Map()), 'run-1', 'sheet-1');
    const trace = [];
    try {
      for (let i=1; i<=7; i++) {
        page.advance(i*25000);
        trace.push({reads:sht31.reads, temp:sht31.inputs[0].value, ma:sim.state.currents.get('D1')});
      }
      const report = analysis.report();
      assert.equal(report.summary.plant.unit,'°C');
      assert.equal(report.summary.plant.timeUs,175000);
      assert.equal(report.summary.sensor,'U2');
      assert.ok(report.points.length>=7 && report.points.every(point=>Number.isFinite(point.value)));
      analysis.close();
      assert.equal(sht31.inputs[0].value,sht31.inputs[0].initial);
      return trace;
    } finally { page.stop(); }
  }
  const working = await run('sensor');
  assert.deepEqual(working.map(p=>p.reads),[1,2,3,4,5,6,7]);
  assert.deepEqual(working.map(p=>p.ma>2),[false,true,true,true,true,false,true]);
  assert.ok(working[1].temp>40 && working[4].temp<30);
  const broken = await run('sensor-open');
  assert.ok(broken.every(p=>p.reads===0 && p.ma===0));
  assert.ok(broken.at(-1).temp>60);
});
