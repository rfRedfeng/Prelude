// Reuse the ordinary page adapter and the actual extension workbench, with
// offline stimuli on the circuit clock. No EDA access or generated waveforms.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeSession } from './page.mjs';
import { Workbench } from '../../extension/src/analysis/workbench.ts';
import { validateCircuit } from '../../core/circuit/index.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';

const resources = new URL('../../lab/stm32-f4/', import.meta.url);
const config = {
  op:'configure', modules:['static','transient','pid','pwm'],
  net:'OUT',negative:'GND',drive:'PWM',ref:'R5',mcu:'U1',intervalUs:10,band:0.04,
};

async function run(bench,circuit,kd,baseline,inspect) {
  const page = await makeSession(circuit,resources,'buck.bin');
  const {sim} = page;
  let cursor = 0;
  const ctx = {
    sim, board:sim.board, sheet:'F429-Buck', runId:'F429-D' + kd,
    state:'paused', randomized:new Map(), active:async () => true,
    advance:async us => page.advance(cursor += us),
    input:async (ref,name,value) => {
      const {uid} = sim.board.parts.find(part => part.ref === ref);
      if (name === 'closed') {
        if (!!value !== sim.closed.has(uid)) sim.toggle(uid);
      } else sim.engine.setPower(uid,name,value);
    },
  };
  const command = args => bench.command(ctx,args);
  try {
    // Both runs boot from the same image and apply exactly one parameter
    // frame at 6 ms. Capture after startup to resolve the disturbances.
    await ctx.advance(6000);
    await command(config);
    const pending = await command({op:'pid',ref:'U1',kp:.25,ki:1/128,kd,target:2.5});
    await ctx.advance(100);
    const applied = await command({op:'report'});
    await ctx.advance(900);
    await command({op:'sweep',ref:'EL1',name:'closed',values:[1],dwellUs:2500});
    await command({op:'sweep',ref:'J1',name:'volts',values:[6],dwellUs:4000});
    await command({op:'sweep',ref:'EL1',name:'closed',values:[0],dwellUs:2500});
    if (baseline) await command({op:'baseline'});
    if (inspect) await inspect({ctx,pending,applied,command,baseline,kd});
  } finally {
    bench.stop();
    page.stop();
  }
  return {...ctx,sim:undefined,state:'stopped'};
}

export async function compareBuck(inspect) {
  const raw = JSON.parse(await readFile(new URL('buck.circuit.json',resources),'utf8'));
  const circuit = validateCircuit(raw,legacyEnvironment);
  const bench = new Workbench();
  try {
    await run(bench,circuit,1,true,inspect);
    const ctx = await run(bench,circuit,1.5,false,inspect);
    const files = {};
    for (const format of ['json','html','csv']) {
      const result = await bench.command(ctx,{op:'export',format});
      files[format] = result.content;
    }
    return files;
  } finally { bench.reset(); }
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw Error('请指定报告输出目录');
  const files = await compareBuck();
  await mkdir(folder,{recursive:true});
  for (const [format,content] of Object.entries(files))
    await writeFile(join(folder,'buck.' + format),content);
}
