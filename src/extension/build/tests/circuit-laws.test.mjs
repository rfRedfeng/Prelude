import assert from 'node:assert/strict';
import test from 'node:test';
import { Network } from '../../src/signals/network.ts';
import { circuitLaws, equivalentResistance } from '../../src/circuit-laws.ts';

const part = (model,ref,...nets) => ({uid:ref,ref,model,nets:['',...nets]});
const r = (ref,a,b,ohms) => ({...part('R',ref,a,b),ohms});
const close = (actual,expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual-expected)<1e-6, String(actual));

function solve(parts) {
	const board = { parts, resistors:parts.filter(p => p.model==='R'), leds:parts.filter(p => p.model==='LED'), sensors:[], switches:[] };
	const network = new Network(board,{vdd:3.3,resistance:new Map()});
	network.drive([],new Set(parts.filter(p=>p.power?.enabled).map(p=>p.uid)),0);
	const loads = board.resistors.map(p=>{
		const drop = network.voltage(p.nets[1],p.nets[2]);
		return {uid:p.uid,drop,ma:drop===null ? null : drop*1000/p.ohms,r:p.ohms};
	});
	return { board,state:{loads,currents:network.currents()},engine:{
		measurements: network.measurements.bind(network), readVoltage: network.voltage.bind(network),
		runUntil:()=>assert.fail('不允许推进运行中的仿真'),
	} };
}

test('同一求解快照按原始支路方向核对节点及独立回路，保留反向和实测误差', () => {
	const src = {...part('INLET','J1','IN','GND'),profile:'prelude.dc',
		power:{enabled:true,volts:5,ohms:0.1,limitMa:500,trip:false,riseUs:0,rippleMv:0}};
	const sim = solve([src,r('R1','X','IN',200),r('R2','X','GND',1000),part('LED','D1','GND','X')]);
	const before = structuredClone(sim.state);
	const {kcl,kvl} = circuitLaws(sim);
	const compact = circuitLaws(sim,false);
	assert.deepEqual(compact.kvl,[]);
	assert.deepEqual(compact.kcl,kcl);
	assert.equal(compact.branches.length,4);
	assert.ok(compact.branches.find(b=>b.ref==='J1').ma < 0);
	assert.deepEqual(sim.state,before);
	assert.equal(kcl.length,3);
	assert.equal(kvl.length,2);
	for (const row of kcl) close(row.residualMa,0);
	for (const loop of kvl) {
		close(loop.residualV,0);
		let last;
		for (const t of loop.terms) {
			const start = t.sign===1?t.from:t.to;
			if (last) assert.equal(start,last);
			last = t.sign===1?t.to:t.from;
		}
		assert.equal(last,loop.terms[0].from);
	}
	const x = kcl.find(n=>n.net==='X');
	assert.ok(x.terms.find(t=>t.ref==='R1').ma < 0);
	assert.ok(x.terms.find(t=>t.ref==='D1').ma > 0);
	sim.state.loads[0].ma += 2;
	sim.state.loads[0].drop += 0.1;
	const altered = circuitLaws(sim);
	close(altered.kcl.find(n=>n.net==='X').residualMa,2);
	assert.ok(altered.kvl.some(loop=>Math.abs(loop.residualV)>0.09));
});

test('理想电源边界、电流未知、缺失的多端器件均不可当作零电流', () => {
	const sim = solve([r('R1','3V3','Y',330),r('R2','Y','GND',330)]);
	const data = circuitLaws(sim);
	close(data.kvl[0].residualV,0);
	close(data.kcl.find(n=>n.net==='Y').residualMa,0);
	const source = data.kcl.find(n=>n.net==='3V3');
	assert.equal(source.residualMa,null);
	assert.match(source.missing.join(''),/理想供电/);
	sim.board.parts.push(part('MCU','U1','Y','GND'));
	const y = circuitLaws(sim).kcl.find(n=>n.net==='Y');
	assert.equal(y.residualMa,null);
	assert.deepEqual(y.missing,['U1']);
	const floating = circuitLaws(solve([r('R3','A','B',100),r('R4','A','B',50)]));
	assert.equal(floating.kvl[0].residualV,null);
	assert.ok(floating.kcl.every(row=>row.residualMa===null && !row.missing.length));
});

test('无源等效支持电桥、并联、短接、开路、即时阻值，不向节点注入测试电流', () => {
	const parts = [r('R1','A','B',100),r('R2','A','C',200),r('R3','B','D',100),
		r('R4','C','D',200),r('R5','B','C',100),r('R6','D','Z',0),r('R7','P','Q',10),
		part('LED','D1','A','Z')];
	const sim = {board:{parts},state:{loads:[]}};
	const eq = (a,b)=>equivalentResistance(sim,a,b);
	close(eq('A','Z').ohms,400/3);
	close(eq('Z','A').ohms,400/3);
	close(eq('D','Z').ohms,0);
	assert.equal(eq('A','P').ohms,null);
	assert.match(eq('P','B').note,/开路/);
	assert.equal(eq('A','unknown').ohms,null);
	sim.state.loads = [{uid:'R1',r:200}];
	// With 1 V at A and D grounded, B = 3/8 V, C = 7/16 V.
	close(eq('A','D').ohms,3200/19);
});

test('NE555 按模型内部路径而非封装顺序取方向，核对实际放电节点与定时回路', () => {
	const sim = solve([
		{...part('NE555','U1','GND','RC','OUT','5V','CTRL','RC','DIS','5V'),profile:'ti.ne555'},
		r('RA','5V','DIS',10000),r('RB','RC','DIS',10000),
		{...part('C','C1','GND','RC'),farads:1e-7},
	]);
	const data = circuitLaws(sim);
	const dis = data.kcl.find(n=>n.net==='DIS');
	close(dis.residualMa,0);
	assert.equal(dis.terms.length,3);
	assert.equal(dis.terms.find(t=>t.ref.includes('DISCH')).to,'GND');
	const loop = data.kvl.find(loop=>loop.terms.some(t=>t.ref==='C1'));
	assert.deepEqual(loop.terms.map(t=>t.from),['GND','RC','DIS']);
	close(loop.residualV,0);
});
