import assert from 'node:assert/strict';
import test from 'node:test';
import { wireLabels,readingColors,toggleLabels,labelSettings } from '../../src/wire-labels.ts';
import { ChargeWindow,WireFlow } from '../../src/wire-flow.ts';

function fixture() {
	const parts=[[0,0],[240,0],[120,-110]].map(([x,y],i)=>({uid:String(i),x,y,pins:[{x,y,number:'1'}],nets:['','N']}));
	const board={parts,wires:[{net:'N',line:[0,0,240,0,120,0,120,-110]}]};
	const graph=new WireFlow(board);
	const win=new ChargeWindow(graph.size);
	const sample=(n=1)=>{
		for (const [i,ma] of [2,-1,-1].entries()) win.sample[graph.pins.get(String(i)).get(1)]=ma*n;
		return graph.read(win,new Set(),true);
	};
	const sim={board,engine:{readVoltage:(a,b)=>{assert.equal(a,'N');assert.equal(b,'GND');return 1.65;}}};
	function read(options={voltage:true,current:true},layer,flows=sample()) {
		const groups=new Map();
		const key=wireLabels(sim,flows,groups,options,layer);
		return {groups,key,labels:key?JSON.parse(key):[]};
	}
	return {read,sample,sim};
}

test('每网标一次对地电压，分支各自读取平均电流和箭头，电压电流可独立开启',()=>{
	const {read,sample}=fixture();
	const all=read();
	assert.equal(all.labels.filter(x=>x==='voltage').length,1);
	assert.equal(all.labels.filter(x=>x==='current').length,3);
	assert.ok(all.groups.has(readingColors.current)&&all.groups.has(readingColors.voltage));
	assert.deepEqual([...read({voltage:true}).groups.keys()],[readingColors.voltage]);
	assert.deepEqual([...read({current:true}).groups.keys()],[readingColors.current]);
	assert.equal(read({}).key,'');
	assert.notEqual(read(undefined,undefined,sample(-1)).key,all.key);
	assert.ok(read(undefined,undefined,sample(0.001)).labels.includes('0.001'));
	assert.equal(read(undefined,undefined,sample(-4e-9)).groups.has(readingColors.current),false);
	assert.equal(read(undefined,undefined,sample(1e-6)).labels.filter(x=>x==='current').length,3);
	assert.equal(read(undefined,undefined,sample(0)).groups.has(readingColors.current),false);
});

test('选中定律时不重叠平均电流，撤去定律恢复，浮空或报警没有误导读数',()=>{
	const {read,sample,sim}=fixture();
	const before=read().key;
	const focus={nets:new Set(['N'])};
	assert.deepEqual([...read(undefined,focus).groups.keys()],[readingColors.voltage]);
	const focused=read(undefined,focus).labels;
	const blocked={...focus,labels:[{x:focused[3],y:focused[4]}]};
	const moved=read(undefined,blocked).labels;
	assert.notDeepEqual(moved,focused);
	assert.ok(!moved.length||Math.abs(moved[3]-focused[3])>=102||Math.abs(moved[4]-focused[4])>=24);
	assert.equal(read().key,before);
	assert.equal(read(undefined,undefined,sample().map(f=>({...f,alarm:true}))).key,'');
	sim.engine.readVoltage=()=>null;
	assert.equal(read().key,'');
});

test('不向同名孤线复制支流读数，不把闭环电流画成零，不开启时不读取求解器',()=>{
	const board={parts:[],wires:[{net:'X',line:[0,0,120,0,120,0,120,120,120,120,0,120,0,120,0,0,240,0,360,0]}]};
	let reads=0;
	const sim={board,engine:{readVoltage:()=>{reads++;return 2;}}};
	assert.equal(wireLabels(sim,[],new Map(),{}),'');
	assert.equal(reads,0);
	const key=wireLabels(sim,[{net:'X',a:{x:240,y:0},b:{x:360,y:0},ma:1}],new Map(),{current:true,voltage:true});
	assert.equal(reads,1);
	assert.equal(JSON.parse(key).filter(v=>v==='current').length,1);
	assert.ok(JSON.parse(key).includes('["X",240,0,360,0]'));
});

test('长线中点被器件引脚挡住时在同段找空位，停用器件的原图空间仍保留',()=>{
	const component={x:200,y:125,uid:'Q1',pins:[{number:'1',x:200,y:34}],nets:['','OTHER']};
	for (const inactive of [true,false]) {
		const board={parts:inactive?[]:[component],omitted:inactive?[component]:[],wires:[{net:'X',line:[0,0,400,0]}]};
		const sim={board,engine:{readVoltage:()=>3.3}};
		const labels=JSON.parse(wireLabels(sim,[],new Map(),{voltage:true}));
		assert.equal(labels[1],'["X",0,0,400,0]');
		assert.equal(labels[3],120);
		assert.equal(labels[4],30);
		const withInstrument={...board,instrumentOrigins:[{x:200,y:30}]};
		assert.equal(wireLabels({...sim,board:withInstrument},[],new Map(),{voltage:true}),'');
	}
});

test('A4 右下标题栏内不放读数，临近导线仍可换边标注',()=>{
	const titleBlock={x:0,y:0,width:1170,height:825,position:3};
	const labels=(y,frame)=>{
		const board={parts:[],wires:[{net:'VOUT',line:[600,y,1000,y]}],titleBlock:frame};
		return wireLabels({board,engine:{readVoltage:()=>3.3}},[],new Map(),{voltage:true});
	};
	assert.ok(labels(120,undefined));
	assert.equal(labels(120,titleBlock),'');
	assert.equal(JSON.parse(labels(195,titleBlock))[4],225);
});

test('原图标注偏好独立存储，不存项目读数，存储失败仍能在会话中切换',async t=>{
	const config=new Map();
	const previous=globalThis.eda;
	globalThis.eda={sys_Storage:{getExtensionUserConfig:key=>config.get(key),setExtensionUserConfig:(key,v)=>!!config.set(key,v)},
		sys_Message:{showToastMessage:()=>{}}};
	t.after(()=>{globalThis.eda=previous;});
	assert.deepEqual(labelSettings(),{voltage:false,current:false});
	for (const [name,expected] of [['Voltage',1],['Current',3],['Voltage',2],['Current',0]]) {
		await toggleLabels('toggle'+name+'Labels');
		assert.equal(config.get('prelude.wireLabels.v1'),expected);
	}
	assert.equal(config.size,1);
	eda.sys_Storage.setExtensionUserConfig=()=>{throw Error('denied');};
	await toggleLabels('toggleCurrentLabels');
	assert.equal(labelSettings().current,true);
	await toggleLabels('toggleCurrentLabels');
});
