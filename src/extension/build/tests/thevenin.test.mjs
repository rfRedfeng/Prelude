import assert from 'node:assert/strict';
import test from 'node:test';
import { thevenin, theveninLoads } from '../../src/thevenin.ts';

function divider() {
	const parts = [
		['R1','3V3','OUT',1000], ['R2','OUT','GND',2000], ['RL','OUT','GND',2000],
	].map(([ref,from,to,ohms])=>({uid:'id'+ref,ref,model:'R',nets:['',from,to],ohms}));
	const loads = parts.map(({uid,ohms:r})=>({uid,r,drop:1.65,ma:1650/r}));
	return { board:{parts},state:{loads},electrical:{vdd:3.3} };
}
const close = (v,n)=>assert.ok(Number.isFinite(v)&&Math.abs(v-n)<1e-6, String(v)+' ≠ '+n);

test('分流电路移除指定负载、置零电源后再预测，不动原图、时间和原始读数',()=>{
	const sim=divider();
	const before=structuredClone(sim);
	const result=thevenin(sim,'idRL');
	assert.ok(result.ok,result.note);
	assert.deepEqual(theveninLoads(sim)[2],{uid:'idRL',ref:'RL',from:'OUT',to:'GND'});
	assert.deepEqual(result.refs,['idR1','idR2']);
	close(result.voc,2.2);
	close(result.ohms,2000/3);
	close(result.predictedMa,0.825);
	close(result.predictedV,1.65);
	close(result.actualMa,result.predictedMa);
	close(result.actualV,result.predictedV);
	assert.deepEqual(sim,before);
});

test('按实例和物理引脚识别端口，反接时实测及预测均换向，预测独立于读数',()=>{
	const sim=divider();
	sim.board.parts[2].physical={'1':'2','2':'1'};
	sim.board.parts[1].ref='RL';
	sim.state.loads[2].ma=0.9;
	const r=thevenin(sim,'idRL');
	assert.ok(r.ok,r.note);
	assert.equal(r.from,'GND');
	close(r.voc,-2.2);
	close(r.ohms,2000/3);
	close(r.predictedV,-1.65);
	close(r.actualV,-1.65);
	close(r.predictedMa,-0.825);
	close(r.actualMa,-0.9);
});

test('使用当前的供电和阻值，承认理想源零内阻，跳线按 1 mΩ',()=>{
	const sim=divider();
	sim.electrical.vdd=3;
	sim.state.loads[0].r=2000;
	const r=thevenin(sim,'idRL');
	close(r.voc,1.5);
	close(r.ohms,1000);
	sim.state.loads[0].r=0;
	close(thevenin(sim,'idRL').ohms,0.001);
	sim.board.parts[2].nets[1]='3V3';
	const rail=thevenin(sim,'idRL');
	close(rail.voc,3);
	close(rail.ohms,0);
	assert.deepEqual(rail.refs,[]);
});

test('缺测、浮空、非线性、未建模及错误端口均不给预测，不误拒仅共地的独立电路',()=>{
	const unsupported={uid:'d',model:'LED',ref:'D1',nets:['','ANOTHER','GND']};
	const sim=divider();
	sim.board.parts.push(unsupported);
	assert.ok(thevenin(sim,'idRL').ok);
	assert.equal(thevenin(sim,'invalid').ok,false);
	for (const change of [
		s=>s.board.parts.push({...unsupported,nets:['','OUT','GND']}),
		s=>s.board.parts[2].nets[1]='GND',
		s=>s.board.parts[2].nets[1]='OPEN',
		s=>s.board.omitted=['Q1'],
		s=>s.state.loads[0].ma=null,
		s=>s.state.loads[2].drop=null,
		s=>s.state.loads[2].r=0,
		s=>s.state.loads.shift(),
	]) {
		const s=divider(); change(s);
		const r=thevenin(s,'idRL');
		assert.ok(!r.ok&&r.note,String(change));
		assert.equal(r.predictedV,null);
		assert.equal(r.ohms,null);
	}
});
