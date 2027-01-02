import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createEnvironment, installPassives, assembleCircuit } from '../../../core/api/index.ts';
import { Network, PinChannel } from '../../../core/solver/index.ts';
import { PortAlarms } from '../../../core/runtime/port-alarms.ts';
import { bind } from '../../src/board.ts';
import { bindingState, bindingModels, compileBindings } from '../../src/bindings.ts';
import { namedVoltage, flagAnchors } from '../../src/power-flags.ts';
import { FirmwareBank } from '../../src/firmware-bank.ts';
import { fixture, symbols } from './fixture.mjs';

const models = createEnvironment();
installPassives(models);
const part = (ref,profile,terminals,extra={}) => ({ref,uid:ref,version:1,profile,terminals,...extra});
const rail = (net,volts,allowReverse=false) => part('@'+net,'prelude.rail',{NET:net},{power:{enabled:true,volts,allowReverse}});
const resistor = (ref,P,N,ohms,extra) => part(ref,'generic.resistor',{P,N},{ohms,...extra});
function setup(...parts) {
 const {board,electrical}=assembleCircuit({version:1,supply:{power:'3V3',ground:'GND',volts:3.3},omitted:[],parts},models);
 const net=new Network(board,electrical,100);
 const alarms=new PortAlarms(board);
 const run=()=>{net.drive([],new Set(parts.filter(p=>p.power?.enabled).map(p=>p.uid)),0);alarms.observe(net,0);};
 run();
 return {board,net,alarms,run};
}

test('电源符号 · 严格识别完整网名，网号与信号名不产生电压，交点不猜网络',()=>{
 for(const [net,value] of [['3V3',3.3],['1V8',1.8],['+5V',5],['+3.30V',3.3],['12v',12],['24V',24]]) assert.equal(namedVoltage(net),value);
 for(const net of ['GND','VCC','VDD','VBUS','IO5V','12','3V3_EN','24V1','-5V','0V',''])assert.equal(namedVoltage(net),undefined);
 const anchor=flagAnchors([{net:'VIN',line:[0,0,10,0]},{net:'OUT',line:[10,0,10,10]}]);
 assert.equal(anchor(0,0,'').name,'VIN');assert.equal(anchor(10,0,'').name,'');
 assert.equal(anchor(10,0,'3V3').name,'3V3');assert.equal(anchor(2,8,'').attached,false);
});
test('保护支路已分流或低于允许值不报警，倒灌超限只记本次峰值，仍可继续计算',()=>{
 const gate=(limit)=>part('Q1','prelude.high-side',{VIN:'3V3',GND:'GND',PWM:'GND',SW:'SW'},{maxReverseMa:limit});
 const source=resistor('R1','5V','SW',100);
 const a=setup(gate(15),source);
 const ma=a.alarms.history().reverse[0].ma;
 assert.ok(Math.abs(ma-1000/100.5)<0.001,String(ma));assert.equal(a.alarms.size,0);
 const protectedGate=setup(gate(0),source,resistor('R2','SW','GND',100));
 assert.equal(protectedGate.alarms.size,0);assert.deepEqual(protectedGate.alarms.history().reverse,[]);
 assert.equal(setup(gate(ma),source).alarms.size,0);
 const b=setup(gate(5),source);
 assert.match(b.alarms.messages()[0],/Q1.*倒灌超限.*SW → VIN.*5 mA/);
 for(let t=0;t<100;t++)b.alarms.observe(b.net,t);
 b.run();assert.equal(b.alarms.size,1);
 const c=setup(gate(undefined),source);
 assert.equal(c.alarms.size,0);assert.equal(c.alarms.history().reverse.length,1);
});
test('允许回馈时源端有回流，无芯片超限时不报警；关闭回馈时不能用虚拟漏电流报倒灌',()=>{
 for(const allow of [false,true]){
  const {net,alarms}=setup(rail('IN',3.3,allow),resistor('R1','5V','IN',100));
  const row=net.measurements().find(p=>p.ref==='@IN');
  assert.ok(allow?row.ma>16.9:Math.abs(row.ma)<0.001,JSON.stringify(row));
  assert.equal(alarms.size,0);
 }
});
test('芯片高侧引脚反向注入与低侧正常灌电流分开，限值按端口使用',()=>{
 const setupPad=(high,limit)=>{
  const pad=new PinChannel(new Map([[7,'IO']]),{pad:()=>({high,low:!high,pullUp:false,pullDown:false})});
  const p={uid:'chip',ref:'U1',maxReverseMa:limit};pad.binding={part:p};
  const {net,alarms}=setup(resistor('R1','5V','IO',100));
  const drives=[];pad.stamp(drives);net.drive(drives,new Set(),0);pad.measure(net);alarms.observe(net,1,[pad]);
  return {pad,alarms};
 };
 const sink=setupPad(false,0);
 assert.ok(sink.pad.ports.get(7).ma<0);assert.equal(sink.alarms.size,0);
 assert.equal(setupPad(true,20).alarms.size,0);
 assert.match(setupPad(true,5).alarms.messages()[0],/U1.*GPIO7 → VDD/);
});
test('网络 3V3 可设 6V，器件按端子压差报警，网络无耐压，未设限不猜测',()=>{
 const {net,alarms}=setup(rail('3V3',6),resistor('R1','3V3','OUT',1000,{maxVolts:2.5}),resistor('R2','OUT','GND',1000));
 assert.ok(Math.abs(net.voltage('3V3','GND')-6)<0.001);
 assert.equal(alarms.size,1);assert.match(alarms.messages()[0],/R1.*过压.*3.000 V.*2.5 V/);
 assert.throws(()=>setup({...rail('3V3',6),maxVolts:1}),/耐压/);
 assert.throws(()=>setup(part('N','prelude.net',{NET:'3V3'},{maxVolts:1})),/耐压/);
 assert.throws(()=>setup(resistor('R1','3V3','GND',10,{maxReverseMa:2})),/反向电流/);
});
test('LDO 的 OUT 由其他支路拉高只有反向压差记录，不凭压差假设倒灌电流',()=>{
 const ldo=part('U1','ams.ams1117-33',{IN:'3V3',OUT:'OUT',GND:'GND'});
 assert.throws(()=>setup({...ldo,maxReverseMa:0}),/反向电流/);
 const {alarms}=setup(ldo,resistor('R1','5V','OUT',1000));
 assert.ok(alarms.history().differential[0].delta>1.6);
 assert.deepEqual(alarms.history().reverse,[]);assert.equal(alarms.size,0);
});
test('原图未识别器件自动开路，禁用主控不带入固件，恢复后只复用同页镜像',async()=>{
 const f=fixture();
 const raw={symbols:symbols(f),components:f.components,wires:[],partial:true};
 const other=f.components['instance-D7'];other.props['Manufacturer Part']='unknown';
 const rows=bindingState(raw).rows;
 const c=Object.fromEntries(rows.map(p=>[p.uid,p.choice]));
 assert.equal(c['instance-D7'].profile,'ignore');
 const board=compileBindings(raw,c,true);
 const chip='instance-U9';const bank=new FirmwareBank();const scope={project:'a',source:'b',frame:'c'};
 bank.prepare(board,scope);
 const image={name:'verified.bin',bytes:new Uint8Array([1])};bank.images.set(chip,image);
 const paused=compileBindings(raw,{...c,[chip]:{...c[chip],disabled:true}},true);
 assert.equal(paused.controllers.length,0);assert.equal(paused.omitted.length,2);
 assert.ok(paused.analog);bank.prepare(paused,scope);assert.equal(bank.images.size,0);
 bank.prepare(board,scope);assert.equal(bank.images.get(chip),image);
 bank.prepare(paused,scope);bank.prepare(board,{...scope,frame:'other'});assert.equal(bank.images.size,0);
});

const circuitParts = name => JSON.parse(readFileSync(new URL('../../../core/circuit/examples/'+name+'.json',import.meta.url),'utf8')).parts;

test('NE555 · 高电平内部压降不能吸收外部电流，OUT 高于 VCC 仅记压差，复位后正常下拉',()=>{
 const timer = () => circuitParts('ne555').slice(0,4);
 const current = net => net.measurements().find(b=>b.path==='VCC → OUT').ma;
 const loaded=setup(...timer(),resistor('Rext','OUT','GND',1000));
 assert.ok(Math.abs(current(loaded.net)-3700/1030)<0.001);
 for(const volts of [4,5,12]){
  const {net,alarms}=setup(...timer(),rail('EXT',volts),resistor('Rext','EXT','OUT',1000));
  assert.ok(Math.abs(net.voltage('OUT','GND')-volts)<0.001);
  assert.equal(current(net),0);
  assert.deepEqual(alarms.history().reverse,[]);
  assert.equal(alarms.size,0);
  const diff=alarms.history().differential;
  if(volts<=5)assert.deepEqual(diff,[]);
  else {assert.equal(diff[0].reference,'VCC'); assert.ok(Math.abs(diff[0].delta-7)<0.001);}
 }
 const parts=timer();
 parts[0].terminals.RESET='GND';
 const low=setup(...parts,rail('EXT',12),resistor('Rext','EXT','OUT',1000));
 assert.equal(current(low.net),0);
 assert.ok(low.net.measurements().find(b=>b.path==='OUT → GND').ma>11);
 assert.deepEqual(low.alarms.history(),{reverse:[],differential:[]});
});

test('Buck · 只对导通的 SW → VIN 计算反向电流，区分允许、超限和禁用',()=>{
 for(const [enabled,limit] of [[true,10],[true,5],[false,0]]){
  const parts=circuitParts('buck');
  parts[0].maxReverseMa=limit;
  if(!enabled) parts.find(p=>p.uid==='RE').terminals.P='GND';
  const {alarms}=setup(...parts,rail('EXT',12),resistor('Rext','EXT','SW',1000));
  const peak=alarms.history().reverse[0];
  if(enabled){
   assert.equal(peak.path,'SW → VIN');
   assert.ok(Math.abs(peak.ma-7)<0.005);
  }else assert.equal(peak,undefined);
  assert.equal(alarms.size,enabled && limit===5 ? 1 : 0);
 }
});

test('NE555 原图 · CONT 和 DISCH 可独立留空，悬空 RESET 仍提示',()=>{
 const model=bindingModels().find(m=>m.id==='ti.ne555');
 assert.deepEqual(model.pins.filter(p=>p.optional).map(p=>p.role),['CONT','DISCH']);
 const pins=model.pins.map(({number})=>({number,x:Number(number),y:0}));
 const terminals=circuitParts('ne555')[0].terminals;
 const pinInfoMap=Object.fromEntries(model.pins.map(({number,role,label})=>[number,{number,name:label,net:role==='DISCH'?'':terminals[role]??''}]));
 const warnings=[];
 const read=()=>bind({uid:'timer',ref:'U1',pins},{props:{Designator:'U1'},pinInfoMap},warnings,model.id);
 const p=read();
 assert.deepEqual(warnings,[]);
 assert.notEqual(p.nets[5],p.nets[7]);
 pinInfoMap[4].net='';
 read();assert.deepEqual(warnings,['U1.4 未连接']);
});
