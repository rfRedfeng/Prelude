import assert from 'node:assert/strict';
import test from 'node:test';
import { circuitLaws } from '../../src/circuit-laws.ts';
import { lawMarkers, tones } from '../../src/law-markers.ts';
import { thevenin } from '../../src/thevenin.ts';
import { CurrentMarkers, currentColors } from '../../src/current-markers.ts';

function divider() {
	const part=(uid,a,b,x,y,u,v)=>({uid,ref:uid,model:'R',nets:['',a,b],pins:[{number:1,x,y},{number:2,x:u,y:v}]});
	const parts=[part('R1','3V3','OUT',-140,0,-100,0),part('R2','OUT','GND',0,-100,0,-140),
		part('R3','OUT','GND',170,-100,170,-140)];
	const wires=[{net:'OUT',line:[-100,0,170,0,0,0,0,-100,170,0,170,-100]},
		{net:'GND',line:[0,-140,0,-230,0,-230,170,-230,170,-230,170,-140]},
		{net:'3V3',line:[-140,0,-200,0]}];
	const powerPads=[{net:'GND',x:0,y:-230},{net:'3V3',x:-200,y:0}];
	const loads=parts.map(({uid},i)=>({uid,r:i?2000:1000,drop:1.65,ma:i?0.825:1.65}));
	const volts={'3V3':3.3,'OUT':1.65,'GND':0};
	return {board:{parts,wires,powerPads},state:{loads},engine:{readVoltage:(a,b)=>volts[a]-volts[b]}};
}
const focus=(mode='kcl',target='OUT')=>({mode,target,enabled:true});
const render=(sim,f=focus())=>lawMarkers(sim.board,circuitLaws(sim),f,f.mode==='thevenin'?thevenin(sim,f.target):undefined);
const stroke=(marks,x,y,u,v)=>marks.some(m=>m.type==='line'&&m.startX===x&&m.startY===y&&m.endX===u&&m.endY===v);

test('KCL 在原图 T 形分流处分色，箭头沿接线，瞬时值换向同步翻转',()=>{
	const sim=divider();
	const {layer,note}=render(sim);
	assert.equal(note,'');
	assert.deepEqual([...layer.nets],['OUT']);
	const blue=layer.groups.get(tones.blue),orange=layer.groups.get(tones.orange);
	assert.ok(stroke(blue,-100,0,0,0));
	assert.ok(stroke(orange,0,0,0,-100));
	assert.ok(stroke(orange,0,0,170,0)&&stroke(orange,170,0,170,-100));
	assert.equal(blue.filter(m=>m.startX===-45.5&&m.startY===0).length,2);
	assert.equal(render(sim).layer.key,layer.key);
	for(const r of sim.state.loads)r.ma*=-1;
	const rev=render(sim).layer;
	assert.notEqual(rev.key,layer.key);
	assert.ok(stroke(rev.groups.get(tones.orange),0,0,-100,0));
	assert.ok(stroke(rev.groups.get(tones.blue),0,-100,0,0));
	assert.equal(rev.groups.get(tones.orange).filter(m=>m.startX===-54.5&&m.startY===0).length,2);
});

test('缺测或零电流无箭头，关闭或无目标时不给图层，标签不补画跨空白连线',()=>{
	const sim=divider();
	sim.state.loads.pop();
	sim.state.loads[1].ma=0;
	sim.board.wires[0].line=[-100,0,0,0,0,0,0,-100,120,0,170,0,170,0,170,-100];
	const {layer}=render(sim);
	assert.ok(!layer.groups.has(tones.orange));
	const gray=layer.groups.get(tones.gray);
	assert.ok(stroke(gray,170,-100,170,0));
	assert.equal(gray.filter(m=>m.startX===170&&Math.abs(m.startY+50)<6).length,0);
	assert.equal(circuitLaws(sim).kcl.find(n=>n.net==='OUT').residualMa,null);
	assert.equal(render(sim,{...focus(),enabled:false}).layer,undefined);
	assert.equal(render(sim,focus('kcl','missing')).layer,undefined);
	assert.match(render(sim,focus('kvl','0')).note,/仅画/);
});

test('KVL 仅连接所选回路，戴维南把所选负载与其余源网络分色',()=>{
	const sim=divider();
	const loop=render(sim,focus('kvl','0'));
	assert.equal(loop.note,'');
	assert.ok(stroke(loop.layer.groups.get(tones.blue),0,0,170,0));
	assert.ok(stroke(loop.layer.groups.get(tones.orange),170,-230,0,-230));
	assert.deepEqual([...loop.layer.nets].sort(),['GND','OUT']);
	assert.ok(loop.layer.labels.length>0);
	const port=render(sim,focus('thevenin','R3')).layer;
	assert.ok(stroke(port.groups.get(tones.orange),170,0,170,-100));
	assert.ok(stroke(port.groups.get(tones.blue),0,-100,0,0));
	assert.equal(port.groups.get(tones.orange).filter(m=>m.type==='circle'&&m.r===7).length,2);
	sim.board.omitted=['D1'];
	assert.equal(render(sim,focus('thevenin','R3')).layer,undefined);
});

test('原图只对已选网络隐藏平均电流动画，故障优先，关闭图层恢复动画',()=>{
	const s=divider(), markers=new CurrentMarkers();
	const flow={net:'OUT',ma:2,a:{x:0,y:0},b:{x:100,y:0},id:0,offset:0,alarm:false};
	const sim={cpu:{cycles:()=>20},visuals:{flows:()=>[flow,{...flow,id:1,net:'OTHER',ma:5}]}};
	const active=render(s).layer;
	const {groups}=markers.read(s.board,sim,0,active);
	assert.ok(!groups.has(currentColors[1])&&groups.has(currentColors[2])&&groups.has(tones.blue));
	flow.alarm=true;
	assert.ok(markers.read(s.board,sim,1,active).groups.has(currentColors[4]));
	flow.alarm=false;
	const restored=markers.read(s.board,sim,2).groups;
	assert.ok(restored.has(currentColors[1])&&!restored.has(tones.blue));
});
