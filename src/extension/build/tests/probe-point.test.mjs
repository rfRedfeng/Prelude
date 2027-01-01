import assert from 'node:assert/strict';
import test from 'node:test';
import { probeByKey, probePoint } from '../../src/probe-point.ts';
import { references } from '../../src/probe-point.ts';
import { WireFlow, ChargeWindow } from '../../src/wire-flow.ts';

test('指向实际线段读取各自平均电流；交叉、端点、分叉和空白不选支路', () => {
	const parts = [[0,0,'n'],[60,0,'n'],[30,30,'n'],[50,-20,'k'],[50,20,'k']].map(([x,y,net], i) =>
		({ uid: String(i), pins: [{ x,y,number:'1' }], nets: ['',net] }));
	const wires = [[60,0,0,0],[30,0,30,30],[50,-20,50,20],[0,0,30,0]].map(line => ({ line, net:'' }));
	const board = { parts, wires };
	const graph = new WireFlow(board);
	const window = new ChargeWindow(graph.size);
	for (const [i,ma] of [5,-2,-3,-4,4].entries()) window.sample[graph.pins.get(String(i)).get(1)] = ma;
	window.advance(500);
	window.sample.fill(0);
	window.advance(1000);
	const sim = { board, visuals: { flows: () => graph.read(window, new Set()) },
		engine: { readVoltage: (net,gnd) => { assert.equal(gnd, 'GND'); return net === 'n' ? 3.3 : 1.2; } } };
	const left = probePoint(sim, 15, 2);
	assert.equal(left.ma, 2.5);
	assert.equal(left.v, 3.3);
	assert.match(left.currentLabel, /平均.*→/);
	assert.equal(probePoint(sim, 42, 0).ma, 1);
	assert.equal(probePoint(sim, 30, 12).ma, 1.5);
	const vertical = probePoint(sim, 50, -10);
	assert.match(vertical.currentLabel, /↑/);
	assert.equal(vertical.ma, -2);
	assert.equal(vertical.v, 1.2);
	for (const [x,y] of [[30,0],[50,0],[50.5,0.5],[0,0],[300,0],[15,10],[NaN,0],[0,Infinity]])
		assert.equal(probePoint(sim,x,y), undefined);
	window.advance(25000);
	assert.equal(probeByKey(sim,left.key).ma, null);
	const reverse = { ...sim, board: { parts, wires: wires.toReversed().map(w => ({ ...w, line: [...w.line.slice(2), ...w.line.slice(0,2)] })) } };
	assert.equal(probePoint(reverse,15,0).key,left.key);
	assert.equal(probeByKey({ ...sim, board: { parts, wires: [] } }, left.key), undefined);
	assert.equal(probeByKey(sim, 'unknown'), undefined);
});

test('闭环电流未定时只给网压，浮空不显示其他同名段的电流，冲突网络不猜', () => {
	const wires = [[0,0,60,0],[60,0,30,30],[30,30,0,0],[80,0,100,0]].map(line => ({ line,net:'n' }));
	const sim = { board: { parts: [], wires }, engine: { readVoltage: () => 2 },
		visuals: { flows: () => [{net:'n', a:{x:80,y:0}, b:{x:100,y:0}, ma:-6}] } };
	const loop = probePoint(sim,20,0);
	assert.equal(loop.v,2);
	assert.equal(loop.ma,null);
	const lead = probePoint(sim,90,0);
	assert.equal(lead.ma,-6);
	sim.engine.readVoltage = () => null;
	assert.equal(probeByKey(sim,lead.key).v,null);
	assert.equal(probeByKey(sim,lead.key).ma,null);
	sim.board = { parts: [], wires: [...wires,{net:'other',line:[0,0,-20,0]}] };
	assert.equal(probePoint(sim,20,0),undefined);
});

test('只命中导线，器件中心不显示读数，切换电压参考网不改变支路电流', () => {
	const led = {model:'LED',uid:'a',ref:'D1',x:0,y:0,pins:[],nets:['','GND','A']};
	const wire = {net:'A',line:[30,0,80,0]};
	const board = {parts:[led, {pins:[],nets:['','B','C','\0private']}],wires:[wire]};
	const sim = {board,engine:{readVoltage:(a,b) => b==='GND' ? 2.05 : b==='B' ? -1.25 : null},
		visuals:{flows:()=>[{net:'A',a:{x:30,y:0},b:{x:80,y:0},ma:3.5}]}};
	assert.deepEqual(references(board),['GND','A','B','C']);
	assert.equal(probePoint(sim,0,0),undefined);
	const point = probePoint(sim,53,0);
	assert.equal(point.v,2.05);
	assert.equal(probeByKey(sim,point.key,'B').v,-1.25);
	assert.equal(probePoint(sim,53,0,'C').v,null);
	assert.equal(probePoint(sim,53,0,'C').ma,3.5);
	sim.visuals.flows=small=>small?[{net:'A',a:{x:30,y:0},b:{x:80,y:0},ma:0.001,alarm:false}]:[];
	assert.equal(probePoint(sim,53,0).ma,0.001);
	sim.visuals.flows=()=>[{net:'A',a:{x:30,y:0},b:{x:80,y:0},ma:0.001,alarm:true}];
	assert.equal(probePoint(sim,53,0).ma,null);
});
