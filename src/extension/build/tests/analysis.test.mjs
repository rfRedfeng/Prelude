import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEnvironment,installPassives,assembleCircuit } from '../../../core/api/index.ts';
import timer from '../../../core/circuit/examples/ne555.json' with { type:'json' };
import { createTimedRuntime } from '../../src/timed-runtime.ts';
import { AnalysisPanel, Workbench } from '../../src/analysis/workbench.ts';
import { RemoteCoordinator } from '../../src/remote.ts';
import { Presets } from '../../src/analysis/presets.ts';
import config from '../../extension.json' with {type:'json'};

async function fixture(t) {
 const models=createEnvironment();installPassives(models);
 const {board,electrical}=assembleCircuit(timer,models);
 const sim=await createTimedRuntime({board,electrical,inputs:new Map(),asset:()=>assert.fail('纯电路不需要固件')});
 const bench=new Workbench();
 const engine=sim.engine;
 const ctx={board,sim,sheet:'v1',runId:'run1',state:'paused',randomized:new Map(),active:async()=>true,
   advance:async us=>engine.runUntil(sim,sim.cpu.cycles()+100*us),
   input:async (ref,name,v)=>{if(name==='farads')engine.setCapacitance(ref,v);else engine.setLoad(ref,v);await ctx.advance(0)},
 };
 t.after(()=>{bench.reset();engine.stop();sim.cpu.free()});
 await ctx.advance(0);
 return {ctx,bench,cmd:q=>bench.command(ctx,q)};
}
const settings={op:'configure',modules:['transient','pwm','static'],net:'RC',ref:'D1',drive:'OUT',intervalUs:5};
test('分析菜单和内嵌面板资源有实际入口',()=>{
 const menu=config.headerMenus.sch[0].menuItems.flatMap(e=>e.menuItems ?? [e]);
 const entry=readFileSync(new URL('../../src/index.ts',import.meta.url),'utf8');
 assert.equal(new Set(menu.map(m=>m.registerFn)).size,menu.length);
 for(const item of menu)assert.ok(entry.includes('function '+item.registerFn+'(') || ['diagnose','selfCheck'].includes(item.registerFn));
 const html=readFileSync(new URL('../../iframe/analysis.html',import.meta.url),'utf8');
 assert.doesNotThrow(()=>new Function(html.split('<script>')[1].split('</script>')[0]));
 assert.ok(html.includes('prelude-analysis-v1'));
 assert.doesNotMatch(html, /<nav|温控与电机/);
 assert.ok(html.includes("const tool='setup';"));
});
test('关闭分析和静态快照不订阅时钟，NE555 真实网表改变电容后周期加倍',async t=>{
 const {ctx,cmd,bench}=await fixture(t);
 assert.equal(ctx.sim.analysisSample,undefined);
 await cmd({...settings,modules:['static']});
 assert.equal(ctx.sim.analysisSample,undefined);
 await ctx.advance(200);
 const before=ctx.sim.cpu.cycles(),dc=await cmd({op:'report'});
 assert.equal(ctx.sim.cpu.cycles(),before);assert.ok(dc.nodes.length>2);assert.equal(dc.latest.us,200);
 await ctx.advance(100);assert.equal((await cmd({op:'report'})).count,1);
 await cmd(settings);assert.ok(ctx.sim.analysisSample);
 const {rows}=await cmd({op:'sweep',ref:'C1',name:'farads',values:[1e-7,2e-7],dwellUs:18000});
 assert.ok(rows[0].min>0 && rows[0].min<rows[0].max && rows[1].min<rows[1].max);
 assert.ok(rows[0].hz>450 && rows[0].hz<510);
 assert.ok(Math.abs(rows[1].hz/rows[0].hz-.5)<.04);
 const report=await cmd({op:'report'});assert.equal(report.theory.farads,2e-7);assert.equal(report.theory.ref,'U1');
 assert.ok(report.pwm.meanMa>0 && report.pwm.meanMa<report.pwm.peakMa);
 assert.equal(ctx.board.parts.find(p=>p.ref==='C1').farads,1e-7);
 await cmd({op:'baseline'});await cmd({op:'clear'});assert.equal(bench.state(ctx).hasBaseline,true);
 assert.equal(bench.state(ctx).report.count,1);
 bench.stop();ctx.runId='run2';
 await assert.rejects(cmd({op:'report'}),/先开启/);
 await cmd(settings);assert.equal(bench.state(ctx).hasBaseline,true);
 await cmd({...settings,net:'OUT'});assert.equal(bench.state(ctx).hasBaseline,false);
 await cmd({op:'disable'});assert.equal(ctx.sim.analysisSample,undefined);
});
test('参数扫描先检查整组值，拒绝运行中写入，图页改变时中止',async t=>{
 const {ctx,cmd}=await fixture(t);await cmd(settings);
 const scan={op:'sweep',ref:'RA',name:'ohms',values:[5000,0],dwellUs:1000};
 await assert.rejects(cmd(scan));assert.equal(ctx.sim.cpu.cycles(),0);
 assert.equal(ctx.sim.electrical.resistance.size,0);
 ctx.state='running';await assert.rejects(cmd({...scan,values:[5000]}),/暂停/);
 ctx.state='paused';let count=0;ctx.active=async()=>++count<3;
 await assert.rejects(cmd({...scan,values:[5000,10000]}),/中止/);
 assert.equal(ctx.sim.cpu.cycles(),100000);assert.equal(ctx.sim.electrical.resistance.get('RA'),5000);
});
test('MCP 和 CLI 复用当前运行，拒绝旧编号并去重扫描，读取不额外推进',async t=>{
 const {ctx,cmd}=await fixture(t);
 const view={map:{frame:'f'},schematic:{parentProjectUuid:'p'},active:async()=>true};
 const remote=new RemoteCoordinator({},()=>({view,runState:'paused',runId:ctx.runId,analysis:cmd}));
 const rpc=(actionId,analysis,runId='run1',origin='cli')=>remote.execute({id:actionId,actionId,method:'analysis',origin,params:{frame:'f',runId,analysis}});
 await assert.rejects(rpc('start',settings,'old'),/不匹配/);
 await assert.rejects(rpc('start',settings,''),/runId/);
 await rpc('start',settings);
 const scan={op:'sweep',ref:'RA',name:'ohms',values:[15000],dwellUs:5000};
 const a=await rpc('scan',scan), b=await rpc('scan',scan,'run1','mcp');
 assert.deepEqual(a,b);assert.equal(ctx.sim.cpu.cycles(),500000);
 const r=await rpc('report',{op:'report'},'run1','mcp');assert.equal(r.us,5000);
 await assert.rejects(rpc('scan',{...scan,dwellUs:5001}),/冲突/);
});
test('独立模型更改与停用、错误配置不清空有效采集',async t=>{
 const {ctx,cmd}=await fixture(t);
 await cmd({...settings,modules:['plant'],plant:{kind:'motor'}});
 await ctx.advance(12000);assert.ok((await cmd({op:'report'})).plant.value>0);
 await cmd({op:'plant',plant:{stall:true}});await ctx.advance(1000);
 await assert.rejects(cmd({...settings,net:'missing'}));
 assert.equal((await cmd({op:'report'})).plant.stalled,true);
 await cmd({op:'plant',plant:{mode:'pid',target:500}});await ctx.advance(5000);
 const motor=await cmd({op:'report'});assert.equal(motor.plantResponse.sag,500);
 assert.equal(motor.response,undefined);
 await cmd({op:'disable'});assert.equal(ctx.sim.analysisSample,undefined);
});
test('模拟宿主 · 面板操作绑定图页，参数组按项目隔离，定位不选择器件',async t=>{
 const {ctx,bench}=await fixture(t),prev=globalThis.eda;
 const page={project:'pr',frame:'fr'},storage=new Map();let reply,file,zoom=0;
 globalThis.eda={sys_MessageBus:{publish:(topic,data)=>{reply=data}},
   sys_Storage:{getExtensionUserConfig:k=>storage.get(k),setExtensionUserConfig:(k,v)=>!!storage.set(k,v)},
   sys_FileSystem:{saveFile:(_,name)=>{file=name}},dmt_EditorControl:{zoomTo:()=>++zoom}};
 t.after(()=>globalThis.eda=prev);
 const panel=new AnalysisPanel(), send=(q)=>panel.receive({...page,runId:ctx.runId,...q},ctx,bench,page);
 await send({...settings,frame:'old'});assert.match(reply.error,/运行已变化/);assert.equal(ctx.sim.analysisSample,undefined);
 await send(settings);assert.equal(reply.enabled,true);
 const stamp=reply.stamp;
 await send({op:'poll',stamp});assert.equal(reply.unchanged,true);assert.equal(reply.points,undefined);
 await ctx.advance(100);await send({op:'poll',stamp});assert.notEqual(reply.stamp,stamp);
 await send({op:'advance',us:2000});assert.equal(reply.report.us,2100);
 await send({op:'locate',ref:'RA'});assert.equal(zoom,1);
 await send({op:'export',format:'csv'});assert.equal(file,'Prelude-analysis.csv');
 const params={kp:.1,ki:0,kd:1,target:2.5};await send({op:'preset',slot:'A',params});
 await send({op:'loadPreset',slot:'A'});assert.deepEqual(reply.preset,params);
 await assert.rejects(new Presets().access({op:'loadPreset',slot:'A'},{...page,project:'different'}));
});

test('窗口独立收取结果，采集发生替换后拒绝旧表单，保留新采集',async t=>{
 const {ctx,bench,cmd}=await fixture(t);
 const prev=globalThis.eda, page={project:'p',frame:'f'},panel=new AnalysisPanel(),replies=[];
 globalThis.eda={sys_MessageBus:{publish:(topic,data)=>replies.push({topic,data})}};
 t.after(()=>globalThis.eda=prev);
 const send=(tool,op)=>panel.receive({...page,id:1,runId:ctx.runId,tool,...op},ctx,bench,page);
 await send('pid',{op:'poll'});
 const first=replies.at(-1);
 assert.equal(first.topic,'prelude-analysis-v1-pid');
 assert.equal(first.data.plantProfiles[0].kind,'firstOrder');
 await send('pwm',settings);
 assert.equal(replies.at(-1).topic,'prelude-analysis-v1-pwm');
 await send('pid',{op:'disable',captureRevision:first.data.captureRevision});
 assert.match(replies.at(-1).data.error,/其他窗口/);
 assert.equal((await cmd({op:'state'})).enabled,true);
 await send('__proto__',{op:'disable'});
 assert.equal(replies.length,3);
});
