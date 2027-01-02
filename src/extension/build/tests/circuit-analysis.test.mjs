import assert from 'node:assert/strict';
import test from 'node:test';
import { CircuitAnalysis, distribution } from '../../src/circuit-analysis.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const request = key => 'prelude-' + key + '-request-v1';
const equivalent = { op:'equivalent', runId:'run1', from:'IN', to:'GND' };

function host(t,paint) {
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'eda');
	t.mock.timers.enable({apis:['setTimeout']});
	const frames = new Map(), listeners = new Map(), messages = [];
	const sheet = { active:true, valid:true, runId:'run1', state:'running', reads:0, opens:0 };
	const parts = [
		{model:'INLET', uid:'s',ref:'J1',nets:['','IN','GND']},
		{model:'R',uid:'r',ref:'R1',nets:['','IN','GND'],ohms:1000},
	];
	const sim = {
		sampleCount:1, cpu:{ cycles:()=>1230, cycles_per_us:()=>10 },
		board:{parts}, state:{ loads:[{uid:'r',r:1000,ma:5,drop:5}] },
		engine:{
			readVoltage:net=>net==='IN'?5:0,
			measurements:()=>{ sheet.reads++; return [{uid:'s',ref:'J1',drop:5,ma:-5}]; },
		},
	};
	const ui = new CircuitAnalysis(() => {
		const runId = sheet.runId;
		return { sim,runId,state:sheet.state,valid:()=>sheet.valid && sheet.runId===runId,
			active:async()=>sheet.pending?.promise ?? sheet.active };
	},paint);
	globalThis.eda = {
		sys_Window:{ getViewportSize:()=>({width:1440,height:900}) },
		sys_IFrame:{
			isIFrameAlreadyExist:id=>frames.has(id), showIFrame:id=>frames.has(id),
			openIFrame(path,w,h,id,opts) {
				sheet.opens++;
				if (sheet.fail) return false;
				frames.set(id,{path,opts});
				return true;
			},
			closeIFrame:id=>frames.delete(id),
		},
		sys_MessageBus:{
			subscribe(topic,fn) {
				assert.ok(!listeners.has(topic));
				listeners.set(topic,fn);
				return {cancel:()=>listeners.delete(topic)};
			},
			publish(topic,data) { messages.push({topic,data}); },
		},
	};
	t.after(async()=>{
		try { await ui.close(); }
		finally {
			t.mock.timers.reset();
			if (previous) Object.defineProperty(globalThis,'eda',previous);
			else delete globalThis.eda;
		}
	});
	const tick = async(ms=40)=>{ t.mock.timers.tick(ms); await settle(); };
	const send = (key,data={op:'ready'})=>listeners.get(request(key))(data);
	const last = key=>messages.findLast(m=>m.topic==='prelude-'+key+'-state-v1')?.data;
	return {ui,frames,listeners,messages,sheet,sim,send,tick,last};
}

test('功率符号按原支路方向计算，未知值与溢出不记为零，幅值降序',()=>{
	const branches = [[5,-3],[-2,-5],[0,5],[null,3],[3,null],[1e308,100]].map(([v,ma],i)=>
		({ref:'P'+i,from:'A',to:'B',v,ma}));
	const rows = distribution({branches},'power');
	assert.deepEqual(rows.map(r=>r.value),[-15,10,0,null,null,null]);
	assert.equal(rows[0].route,'A → B');
	assert.equal(distribution({branches},'current').at(-1).value,null);
});

test('同时打开电压、电流和功率仅取同一帧，菜单复用已有窗口',async t=>{
	const {ui,frames,sheet,send,tick,last,messages} = host(t);
	const views = ['voltage','current','power'];
	await Promise.all(views.map(k=>ui.open(k)));
	await ui.open('current');
	assert.equal(sheet.opens,3);
	for (const key of views) {
		assert.equal(frames.get('prelude-'+key+'-v1').path,'/dist/view-'+key+'.html');
		send(key); send(key);
	}
	await tick();
	assert.equal(sheet.reads,1);
	assert.equal(messages.length,3);
	for (const key of views) {
		assert.equal(last(key).runId,'run1');
		assert.equal(last(key).us,123);
	}
	assert.deepEqual(last('voltage').rows.map(r=>r.value),[5,0]);
	assert.deepEqual(last('current').rows.map(r=>r.value),[-5,5]);
	assert.deepEqual(last('power').rows.map(r=>r.value),[-25,25]);
});

test('等效只用当前运行中的合法节点与阻值，拒绝伪造结果和跨通道请求',async t=>{
	const {ui,send,tick,last,messages,sheet} = host(t);
	await ui.open('laws');
	await ui.open('current');
	send('current',equivalent);
	for (const invalid of [null,{}, {...equivalent,runId:'old'}, {...equivalent,to:3}, {...equivalent,op:'setLoad'}])
		send('laws',invalid);
	await tick();
	assert.equal(messages.length,0);
	send('laws',{...equivalent,to:'not-a-node'});
	send('laws');
	await tick();
	assert.equal(last('laws').data.equivalent,undefined);
	sheet.state='paused';
	send('laws',{...equivalent,ohms:3});
	await tick();
	assert.equal(last('laws').data.equivalent.ohms,1000);
	assert.equal(last('laws').state,'paused');
	sheet.runId='run2';
	ui.reset();
	send('laws',equivalent);
	send('laws');
	await tick();
	assert.equal(last('laws').data.equivalent,undefined);
});

test('图页失效、无样本、超时及重置均不发布旧运行数据',async t=>{
	const {ui,sim,sheet,send,tick,last,messages} = host(t);
	await ui.open('laws');
	for (const [active,valid,count,state] of [[false,true,1,'inactive'],[true,false,1,'inactive'],[true,true,0,'idle']]) {
		Object.assign(sheet,{active,valid});
		sim.sampleCount=count;
		send('laws');
		await tick();
		assert.equal(last('laws').state,state);
		assert.ok(!last('laws').data && !last('laws').runId);
	}
	sim.sampleCount=1;
	sheet.pending=Promise.withResolvers();
	send('laws');
	await tick();
	await tick(2300);
	assert.equal(last('laws').state,'inactive');
	sheet.pending=Promise.withResolvers();
	send('laws');
	await tick();
	ui.reset();
	const count = messages.length;
	sheet.pending.resolve(true);
	await settle();
	assert.equal(messages.length,count);
	assert.equal(last('laws').state,'idle');
	assert.equal(sheet.reads,0);
});

test('打开失败与关闭时释放订阅，重开不受上次待发消息或关闭回调影响',async t=>{
	const {ui,sheet,listeners,frames,send,tick,last} = host(t);
	sheet.fail=true;
	await assert.rejects(ui.open('laws'));
	assert.equal(listeners.size,0);
	sheet.fail=false;
	await ui.open('laws');
	const old = listeners.get(request('laws'));
	const {opts} = frames.get('prelude-laws-v1');
	send('laws',equivalent);
	await ui.close();
	assert.equal(listeners.size,0);
	assert.equal(frames.size,0);
	await ui.open('laws');
	opts.buttonCallbackFn('close');
	old(equivalent);
	send('laws');
	await tick();
	assert.equal(last('laws')?.runId,'run1');
	assert.equal(last('laws').data.equivalent,undefined);
	frames.get('prelude-laws-v1').opts.buttonCallbackFn('close');
	assert.equal(listeners.size,0);
});

test('暂停时也能切换图层，拒绝旧请求，失焦、过期和关闭时清空原图',async t=>{
	const paints=[];
	const {sim,ui,sheet,send,tick,last}=host(t,layer=>paints.push(layer));
	sheet.state='paused';
	sim.board.wires=[{net:'IN',line:[0,0,180,0]}];
	sim.board.parts.forEach((p,i)=>p.pins=[{number:1,x:180*i,y:0}]);
	await ui.open('laws');
	const layer={op:'layer',mode:'kcl',target:'IN',enabled:true,runId:sheet.runId};
	for (const patch of [{mode:'bogus'},{mode:'kvl',target:'-1'},{runId:'old'},{enabled:1}])send('laws',{...layer,...patch});
	await tick();
	assert.equal(last('laws'),undefined);
	send('laws',layer);await tick();
	assert.equal(last('laws').state,'paused');
	assert.ok(paints.at(-1).nets.has('IN'));
	send('laws',{...layer,enabled:false});await tick();
	assert.equal(paints.at(-1),undefined);
	send('laws',layer);await tick();
	await tick(3900);
	assert.equal(paints.at(-1),undefined);
	send('laws');await tick();
	assert.equal(last('laws').data.layer,null);
	send('laws',layer);await tick();
	sheet.active=false;
	send('laws');await tick();
	assert.equal(paints.at(-1),undefined);
	sheet.active=true;
	send('laws',layer);await tick();
	assert.ok(paints.at(-1));
	await ui.close();
	assert.equal(paints.at(-1),undefined);
});
