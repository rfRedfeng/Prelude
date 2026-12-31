// Run in an isolated local project through the desktop client's invoke API.
// The caller supplies only assets from the candidate and the chosen example.
import { createAssembler, createEnvironment, installPassives } from '../../core/api/index.ts';
import { installEsp } from '../../kernel/ESP/index.ts';
import { installDisplays } from '../../core/devices/displays.ts';
import { installSht31 } from '../../core/devices/sht31.ts';
import { readBoard, readPage } from '../../extension/src/sheet.ts';
import { readLabPage } from '../../extension/src/lab-page.ts';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { Recorder } from '../../core/measurement/recorder.ts';
import { decode } from '../../core/measurement/decode.mjs';

export async function probe(args) {
 const page = await readPage();
 const index = args.index;
 const lab = index === 1 ? null : await readLabPage(await eda.sch_PrimitiveComponent.getAll('part', false));
 const board = lab?.board ?? await readBoard(page.uuid);
 const models = createEnvironment(), drivers = new Map();
 installPassives(models);
 installEsp(models);
 installDisplays(models, drivers);
 installSht31(models, drivers);
 const {circuit} = fromBoard(board, models);
 const uid = ref => circuit.parts.find(p=>p.ref===ref).uid;
 const asset = async name=>Uint8Array.from(atob(args.assets[name]),c=>c.charCodeAt(0));
 const firmware = [{uid:uid('U1'),target:'esp32c3',engine:'esp32sim',asset:'app.bin'}];
 const recorder = new Recorder();
 const nets = ['GND',board.gpio.get(index===1?5:4),board.gpio.get(index===1?6:5)];
 if(index===2) nets.push(board.gpio.get(7));
 recorder.begin(nets.map((net,i)=>({net,channel:i?'D'+(i-1):'GND',label:net})));
 const ms = index===3?2400:1000;
 recorder.request(ms);
 const session=await createAssembler({models,drivers}).createSession({asset,circuit,firmware},{recorder});
 const states=[];
 try {
  if(index===1) for(const [i,t] of [28,29,30,29,28].entries()){
    session.setInput({uid:uid('U2'),name:'temperature',value:t});
    session.advanceTo((i+1)*200000);
    const r=session.observe();
    states.push([t,r.currentsMA[uid('LED1')],r.devices[uid('U2')].reads]);
  }
  if(index===2) for(const [time,sw,closed] of [[550],[650,'SW1',true],[750,'SW2',true],[850,'SW1',false],[1000,'SW2',false]]){
    if(sw) session.setInput({uid:uid(sw),name:'closed',value:closed});
    session.advanceTo(time*1000);
    states.push([time,session.observe().currentsMA[uid('LED1')]]);
  }
  if(index===3) for(const time of [1200,1400,1550,1950,2400]){
   session.advanceTo(time*1000);
   const screens=session.observe().displays;
   states.push([time,screens.map(s=>s.lines??Array.from(s.pixels))]);
  }
  recorder.advance(ms*1e9);
  const seg=recorder.status().segment, rows=[];
  for(let i=0;rows.length<seg.count;i++){
    const part=recorder.chunk(seg.id,i).rows;
    if(!part.length)throw Error('missing chunk');
    rows.push(...part);
  }
  const frames=decode(rows,seg.end,{protocol:'i2c',x:1,y:2,threshold:1.65});
  const rises=rows.filter((r,i)=>i>0&&rows[i-1][3]<1.65&&r[3]>1.65);
  return {states,frames:frames.length,addresses:[...new Set(frames.map(f=>f.label))],samples:rows.length,periodUs:rises.length>2?(rises[2][0]-rises[1][0])/1e6:null,instruments:[lab?.analyzer?.ref,lab?.scope?.ref],warnings:session.observe().warnings};
 } finally {session.stop()}
}
