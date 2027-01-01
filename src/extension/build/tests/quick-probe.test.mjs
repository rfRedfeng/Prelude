import assert from 'node:assert/strict';
import test from 'node:test';
import { QuickProbe } from '../../src/quick-probe.ts';

const request = 'prelude-probe-request-v1';
const telemetry = 'prelude-probe-state-v1';
const settle = () => new Promise(resolve => setImmediate(resolve));
const pin = ({ epoch, runId, point }, pinned = true) => ({ op: 'pin', epoch, runId, key: point.key, pinned });

async function open(t) {
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'eda');
	t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 100000 });
	const messages = [], frames = new Map(), listeners = new Map();
	const sheet = { active:true, valid:true, runId:'run1', state:'running', x:20, y:0, v:3.3, calls:0, opens:0 };
	const sim = {
		sampleCount: 1,
		cpu: { cycles: () => 12300, cycles_per_us: () => 10 },
		board: { parts:[], wires:[{net:'DC', line:[0,0,40,0]}, {net:'GND', line:[0,30,40,30]}] },
		engine: { readVoltage: (net,ref) => (net === 'DC' ? sheet.v : 0) - (ref === 'DC' ? sheet.v : 0) },
	};
	const paint = [];
	const probe = new QuickProbe(() => ({
		sim, runId:sheet.runId, state:sheet.state,
		valid:() => sheet.valid, active:async () => sheet.active,
	}), b => paint.push(b));
	globalThis.eda = {
		sys_Window: { getViewportSize: () => ({width:1200,height:800}) },
		sys_IFrame: {
			isIFrameAlreadyExist:id => frames.has(id),
			showIFrame:id => frames.has(id),
			openIFrame(path, width, height, id, options) {
				assert.equal(path, '/iframe/quick-probe.html');
				frames.set(id,options);
				sheet.opens++;
				return true;
			},
			closeIFrame:id => frames.delete(id),
		},
		sys_MessageBus: {
			subscribe(topic, fn) {
				assert.equal(topic,request);
				assert.equal(listeners.has(topic),false);
				listeners.set(topic,fn);
				return { cancel:() => listeners.delete(topic) };
			},
			publish(topic,data) {
				assert.equal(topic,telemetry);
				messages.push(data);
			},
		},
		sch_SelectControl: { async getCurrentMousePosition() {
			sheet.calls++;
			return sheet.pending?.promise ?? {x:sheet.x,y:sheet.y};
		} },
	};
	t.after(async () => {
		try { await probe.close(); }
		finally {
			t.mock.timers.reset();
			if (previous) Object.defineProperty(globalThis,'eda',previous);
			else delete globalThis.eda;
		}
	});
	const tick = async () => { t.mock.timers.tick(150); await settle(); return messages.at(-1); };
	const send = async data => { await listeners.get(request)(data); await settle(); };
	await probe.open();
	await tick();
	assert.equal(sheet.calls,0);
	await send({op:'ready'});
	await tick();
	return { paint, sheet, probe, frames, listeners, messages, send, tick };
}

test('快速测量只开一个浮窗，固定后重读原支路，恢复跟随才切换测点', async t => {
	const {probe,sheet,send,tick,messages} = await open(t);
	const first = messages.at(-1);
	assert.equal(first.point.v,3.3);
	assert.equal(first.us,1230);
	assert.ok(first.epoch && Number.isFinite(first.seq));
	await probe.open();
	assert.equal(sheet.opens,1);
	await send({op:'ready'});
	await send(pin(first));
	sheet.y = 30;
	sheet.v = 2.8;
	sheet.state = 'paused';
	const locked = await tick();
	assert.equal(locked.pinned,true);
	assert.equal(locked.state,'paused');
	assert.equal(locked.point.key,first.point.key);
	assert.equal(locked.point.v,2.8);
	assert.ok(locked.seq > first.seq);
	await send(pin(locked,false));
	const candidate = await tick();
	assert.equal(candidate.point.key,first.point.key);
	assert.match(candidate.tip,/上次测点/);
	const following = await tick();
	assert.ok(!following.pinned);
	assert.notEqual(following.point.key,locked.point.key);
	assert.equal(following.point.v,0);
});

test('快速测量拒绝过期窗口、旧运行和其他测点的固定请求，离开图页不泄露旧值', async t => {
	const {probe,sheet,send,tick,messages} = await open(t);
	const first = messages.at(-1);
	for (const wrong of [{epoch:'retired'},{runId:'old'},{key:'other'}]) {
		await send({...pin(first),...wrong});
		assert.ok(!(await tick()).pinned);
	}
	sheet.active = false;
	const inactive = await tick();
	assert.equal(inactive.state,'inactive');
	assert.ok(!inactive.point);
	sheet.active = true;
	sheet.runId = 'run2';
	probe.reset();
	await send({op:'ready'});
	await send(pin(first));
	const current = await tick();
	assert.equal(current.runId,'run2');
	assert.ok(!current.pinned);
});

test('快速测量关闭后不再轮询，未返回的鼠标坐标不得跨窗口发布', async t => {
	const {probe,sheet,frames,listeners,tick,messages} = await open(t);
	sheet.pending = Promise.withResolvers();
	const previous = sheet.calls;
	await tick();
	const calls = sheet.calls;
	assert.equal(calls,previous + 1);
	await tick();
	assert.equal(sheet.calls,calls);
	await probe.close();
	const count = messages.length;
	assert.equal(frames.size,0);
	assert.equal(listeners.size,0);
	sheet.pending.resolve({x:20,y:30});
	await settle();
	await tick();
	assert.equal(sheet.calls,calls);
	assert.equal(messages.length,count);
});

test('等待坐标时切页或重置，迟到的测点不能覆盖失效状态', async t => {
	const { probe, sheet, messages, tick } = await open(t);
	for (const reason of ['inactive', 'idle']) {
		sheet.pending = Promise.withResolvers();
		await tick();
		if (reason === 'inactive') sheet.active = false;
		else probe.reset();
		sheet.pending.resolve({ x:20, y:30 });
		await settle();
		const reply = messages.at(-1);
		assert.equal(reply.state,reason);
		assert.ok(!reply.point && !reply.pinned);
		sheet.pending = undefined;
		sheet.active = true;
		assert.equal((await tick()).point.v,3.3);
	}
});

test('鼠标查询挂起后能超时恢复，旧结果不覆盖新读数，心跳停止后休眠', async t => {
	const { sheet, messages, tick, send } = await open(t);
	sheet.pending = Promise.withResolvers();
	await tick();
	t.mock.timers.tick(2200);
	await settle();
	assert.equal(messages.at(-1).state,'inactive');
	assert.ok(!messages.at(-1).point);
	const late = sheet.pending;
	sheet.pending = undefined;
	await send({ op:'ready' });
	assert.equal((await tick()).point.v,3.3);
	const count = messages.length;
	late.resolve({ x:20, y:30 });
	await settle();
	assert.equal(messages.length,count);
	t.mock.timers.tick(4000);
	await settle();
	const calls = sheet.calls;
	await tick();
	assert.equal(sheet.calls,calls);
	await send({op:'ready'});
	assert.ok(sheet.calls > calls);
});

test('悬停气泡只在命中导线时出现，参考网受当前会话约束，固定保留位置', async t => {
	const {sheet,probe,send,tick,paint,messages} = await open(t);
	const first = messages.at(-1);
	assert.deepEqual(first.nets,['GND','DC']);
	assert.equal(paint.at(-1).v,3.3);
	const request = { op:'reference', epoch:first.epoch, runId:first.runId, reference:'DC' };
	await send({...request,reference:'invalid'});
	assert.equal((await tick()).reference,'GND');
	await send({...request,runId:'old'});
	assert.equal((await tick()).reference,'GND');
	await send(request);
	assert.equal((await tick()).point.v,0);
	assert.equal(paint.at(-1).reference,'DC');
	sheet.x=77;
	const last = await tick();
	assert.equal(paint.at(-1),undefined);
	await send(pin(last));
	await tick();
	assert.equal(paint.at(-1).x,20);
	assert.equal(paint.at(-1).pinned,true);
	probe.reset();
	assert.equal(paint.at(-1),undefined);
	sheet.x=20;
	assert.equal((await tick()).reference,'GND');
	await probe.close();
	assert.equal(paint.at(-1),undefined);
});
