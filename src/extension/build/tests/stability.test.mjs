import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnvironment, installPassives, assembleCircuit } from '../../../core/api/index.ts';
import timer from '../../../core/circuit/examples/ne555.json' with { type: 'json' };
import { Controller } from '../../src/controller.ts';
import { SchematicPage } from '../../src/schematic-page.ts';
import { installRemote, REQUEST_TOPIC_V2, REPLY_TOPIC_V2 } from '../../src/automation.ts';
import { topic } from '../../src/engine-profile.ts';

const setup = { op: 'configure', modules: ['transient', 'pwm'], net: 'RC', drive: 'OUT', ref: 'D1', intervalUs: 1 };
const sweep = { op: 'sweep', ref: 'RA', name: 'ohms', values: [5000, 8000], dwellUs: 250000 };

// Only the editor APIs are simulated. Both recorders subscribe to the same
// solved NE555 output through the ordinary page controller and message bus.
async function host(t, circuit = timer) {
	const previous = globalThis.eda;
	const doc = { uuid: 'f', tabId: 't', parentProjectUuid: 'p', documentType: 1 };
	const subscriptions = new Map(), listeners = new Map(), messages = [], replies = new Map();
	const bus = {
		subscribe(name, fn) {
			assert.equal(subscriptions.has(name), false);
			subscriptions.set(name, fn);
			return { cancel: () => subscriptions.delete(name) };
		},
		publish(name, data) {
			if (name === REPLY_TOPIC_V2) replies.set(data.id, data);
			return subscriptions.get(name)?.(data);
		},
	};
	globalThis.eda = {
		sys_MessageBus: bus, sys_IFrame: { isIFrameAlreadyExist: () => false, closeIFrame: () => true },
		sch_Event: {
			addPrimitiveEventListener: (name, _, fn) => listeners.set(name, fn),
			addMouseEventListener: (name, _, fn) => listeners.set(name, fn),
			removeEventListener: name => listeners.delete(name),
		},
		sys_Message: { showToastMessage: message => messages.push(message) },
		sys_Dialog: { showInformationMessage: message => messages.push(message) },
		dmt_SelectControl: { getCurrentDocumentInfo: () => ({ ...doc }) },
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: doc.parentProjectUuid }) },
	};
	let owner;
	async function open() {
		const env = createEnvironment();
		installPassives(env);
		const { board } = assembleCircuit(circuit, env);
		board.wires = [];
		for (const part of board.parts) Object.assign(part, { props: {}, pins: [], id: part.uid });
		if (board.switches.length) {
			board.powerPads = [];
			board.wires = [{ line: [50, 0, 100, 0], net: 'DC' }, { line: [140, 0, 200, 0], net: 'LAMP' }];
			for (const [uid, xs] of [['SW1', [0, 0, 50, 50]], ['R2', [100, 140]], ['D2', [240, 200]]]) {
				const part = board.parts.find(p => p.uid === uid);
				part.pins = xs.map((x, i) => ({ number: String(i + 1), x, y: 0 }));
				Object.assign(part, { x: (xs[0] + xs.at(-1)) / 2, y: 0 });
			}
		}
		const clips = [{ channel: 'D0', net: 'OUT', label: 'OUT' }, { channel: 'GND', net: 'GND', label: 'GND' }];
		const instruments = ['scope', 'analyzer'].map(kind => ({
			uid: '@' + kind + ':1', kind, body: { ref: kind === 'scope' ? 'SC1' : 'LA1' }, clips,
		}));
		const view = new SchematicPage({ ...doc }, { board, sheetVersion: 'v1', instruments });
		view.rebuild = () => view.ensure();
		owner = new Controller();
		await owner.attachLab(view);
		return owner;
	}
	t.after(async () => {
		try { await owner?.dispose(); }
		finally { globalThis.eda = previous; }
	});
	const control = data => bus.publish(topic, data);
	installRemote(q => control({ type: 'rpc', q }), undefined, q => owner.interrupt(q));
	async function rpc(id, method, params) {
		await bus.publish(REQUEST_TOPIC_V2, { id, method, params: { frame: doc.uuid, ...params } });
		assert.ok(replies.has(id), id);
		return replies.get(id);
	}
	return { c: await open(), open, subscriptions, listeners, doc, messages, control, rpc };
}

test('暂停中图上开关、面板和远程通断即时刷新 LED 与导线，保留独立 NE555 的 PWM 亮度', async t => {
	const circuit = structuredClone(timer);
	circuit.parts.push(
		{ uid: 'SW1', ref: 'SW1', profile: 'bzcn.tsa016', version: 1, terminals: { A: '3V3', A2: '3V3', B: 'DC', B2: 'DC' } },
		{ uid: 'R2', ref: 'R2', profile: 'generic.resistor', version: 1, ohms: 330, terminals: { P: 'DC', N: 'LAMP' } },
		{ uid: 'D2', ref: 'D2', profile: 'xinglight.green', version: 1, terminals: { A: 'LAMP', K: 'GND' } },
	);
	const { c, listeners, control, rpc } = await host(t, circuit);
	const { runId } = await c.startRun('panel', { paused: true });
	const old = await c.advanceRun(20123, runId);
	const pwm = old.leds.find(p => p.uid === 'D1');
	assert.ok(pwm.meanMA > 0 && Math.abs(pwm.meanMA - pwm.ma) > 0.5);
	const check = enabled => {
		const result = c.resultRun();
		assert.equal(result.us, old.us);
		assert.deepEqual(result.leds.find(p => p.uid === 'D1'), pwm);
		const lamp = result.leds.find(p => p.uid === 'D2');
		assert.equal(lamp.meanMA, lamp.ma);
		assert.equal(lamp.visualBrightness, lamp.brightness);
		assert.equal(lamp.lit, enabled);
		const flows = c.sim.visuals.flows();
		assert.equal(flows.length, enabled ? 2 : 0);
		for (const flow of flows) assert.ok(Math.abs(Math.abs(flow.ma) - lamp.ma) < 1e-5);
	};
	globalThis.eda.sch_SelectControl = { getAllSelectedPrimitives_PrimitiveId: () => ['SW1'], clearSelected() {} };
	const click = () => listeners.get('prelude-page-v1-mouse')('selected');
	check(false);
	await click();
	check(true);
	await click();
	check(false);
	assert.ok((await rpc('on', 'input', { ref: 'SW1', name: 'closed', value: 1, runId })).ok);
	check(true);
	c.panels.slots[0] = 'SW1';
	await control({ type: 'switch', uid: 'SW1', slot: 0, closed: false });
	check(false);
});

test('重复启停、暂停恢复和双仪器共时钟，停止后不保留采样回调', async t => {
	const { c, messages } = await host(t);
	const count = Number(process.env.PRELUDE_STRESS_RUNS ?? 12);
	const ids = new Set();
	for (let i = 0; i < count; i++) {
		const { runId } = await c.startRun('panel', { paused: true });
		assert.ok(!ids.has(runId));
		ids.add(runId);
		const sim = c.sim;
		const q = { id: 'configure' + i, method: 'analysis', params: { frame: 'f', analysis: setup, runId } };
		await c.runCommand(q);
		await c.resumeRun('menu', runId);
		await c.pauseRun('mcp', runId);
		const initial = sim.cpu.cycles();
		await c.tick();
		assert.equal(sim.cpu.cycles(), initial);
		for (const ref of ['LA1', 'SC1']) c.captureRun(ref, 4, runId);
		const { instruments, startedAt } = await c.advanceRun(4000, runId);
		assert.equal(instruments.length, 2);
		const rows = instruments.map(({ ref, segment }) => {
			assert.ok(segment.done && segment.count >= 3);
			return c.samplesRun(ref, startedAt, segment.id, 0, runId).rows;
		});
		assert.deepEqual(rows[0], rows[1]);
		assert.ok(sim.samples.length <= 256);
		assert.ok(c.history.lines.length <= 100);
		assert.equal((await c.stopRun('cli', runId)).state, 'idle');
		assert.equal(sim.analysisSample, undefined);
		assert.equal(c.sim, undefined);
		assert.equal(c.native.connected, false);
		assert.equal(c.native.ownsOutput, false);
		if (globalThis.gc && (i + 1) % 25 === 0) {
			globalThis.gc();
			t.diagnostic(JSON.stringify({ runs: i + 1, heapUsed: process.memoryUsage().heapUsed }));
		}
	}
	assert.deepEqual(messages, []);
});

test('图页 MCP 停止可中断 CLI 长扫描，不需等所有档位完成', async t => {
	const { c, rpc } = await host(t);
	const { runId } = await c.startRun('panel', { paused: true });
	assert.ok((await rpc('setup', 'analysis', { runId, analysis: setup })).ok);
	const sim = c.sim;
	const run = sim.engine.runInterval.bind(sim.engine);
	let stopping;
	sim.engine.runInterval = (...args) => {
		const result = run(...args);
		if (args[1] > 0) stopping ??= rpc('stop', 'stop', { runId });
		return result;
	};
	const result = await rpc('scan', 'analysis', { runId, analysis: sweep });
	assert.ok((await stopping).ok);
	assert.equal(result.ok, false);
	assert.match(result.error, /中止|中断/);
	assert.ok(sim.cpu.cycles() < sweep.dwellUs * sim.cpu.cycles_per_us());
	assert.equal(sim.electrical.resistance.get('RA'), 5000);
	assert.equal(c.sim, undefined);
	assert.equal(sim.analysisSample, undefined);
	assert.equal((await c.startRun('cli', { paused: true })).state, 'paused');
});

test('跨项目、旧协议和旧运行的停止请求不打断当前图页的扫描', async t => {
	const { c } = await host(t);
	const { runId } = await c.startRun('panel', { paused: true });
	const q = { id: 'scan', method: 'analysis', params: { frame: 'f', runId } };
	await c.runCommand({ ...q, params: { ...q.params, analysis: setup } });
	const ctx = c.analysisContext();
	for (const [n, modifier] of [{ project: 'other' }, { runId: 'old' }, { protocolVersion: 1 }].entries()) {
		const { protocolVersion, ...fields } = modifier;
		await c.request({ id: 'stop' + n, method: 'stop', protocolVersion, params: { ...q.params, ...fields } });
		assert.equal(await ctx.active(), true);
	}
	const { rows } = await c.runCommand({ ...q, params: { ...q.params, analysis: { ...sweep, dwellUs: 100 } } });
	assert.equal(rows.length, 2);
});

test('求解器释放异常仍回收主控和图层，随后可重新启动', async t => {
	const { c } = await host(t);
	const { runId } = await c.startRun('menu', { paused: true });
	const sim = c.sim;
	let frees = 0;
	sim.cpu.free = () => { frees++; };
	const stop = sim.engine.stop.bind(sim.engine);
	sim.engine.stop = () => { stop(); throw Error('求解器清理失败'); };
	await assert.rejects(c.stopRun('panel', runId), /求解器清理失败/);
	assert.equal(frees, 1);
	assert.equal(c.sim, undefined);
	assert.equal(c.native.connected, false);
	assert.equal(c.paused, false);
	assert.equal((await c.startRun('panel', { paused: true })).state, 'paused');
});

test('切换工程时单个失效浮窗不会阻断其余清理，同图页编号可安全重开', async t => {
	const { c, open, doc, subscriptions, listeners } = await host(t);
	const { runId } = await c.startRun('menu', { paused: true });
	await c.inputRun('RA', 'ohms', 4500, runId);
	const closed = [];
	c.panels.opened.add(0);
	c.panels.opened.add(1);
	globalThis.eda.sys_IFrame.closeIFrame = async id => {
		closed.push(id);
		if (closed.length === 1) throw Error('窗口已经销毁');
	};
	doc.parentProjectUuid = 'p2';
	await c.enqueue(() => c.tick());
	assert.equal(c.sim, undefined);
	assert.equal(c.disposed, true);
	assert.equal(subscriptions.has(topic), false);
	assert.equal(listeners.size, 0);
	assert.equal(closed.length, 2);
	assert.deepEqual(c.panels.slots, []);
	const next = await open();
	const started = await next.startRun('menu', { paused: true });
	assert.notEqual(started.runId, runId);
	assert.equal(next.sim.electrical.resistance.size, 0);
	await assert.rejects(next.stopRun('cli', runId), /不匹配/);
});

test('长采集限制仪器与波形缓存，并拒绝向已切换工程返回旧运行状态', async t => {
	const { c, doc } = await host(t);
	const { runId } = await c.startRun('panel', { paused: true });
	await c.runCommand({ id: 'setup', method: 'analysis', params: { runId, frame: 'f', analysis: setup } });
	const windows = Number(process.env.PRELUDE_STRESS_WINDOWS ?? 3);
	for (let i = 0; i < windows; i++) {
		const current = await c.advanceRun(8000, runId);
		assert.equal(current.us, (i + 1) * 8000);
		assert.ok(c.sim.samples.length <= 256);
		for (const item of c.native.instruments)
			assert.ok(c.history.recorderFor(item).status().recent.length <= 256);
	}
	const plot = c.bench.state(c.analysisContext(), true);
	assert.equal(plot.points.length, 2048);
	assert.ok(plot.report.clipped);
	doc.parentProjectUuid = 'other';
	const status = await c.runCommand({ id: 'read', method: 'status', params: {} });
	assert.equal(status.project, 'other');
	assert.equal(status.ready, false);
	assert.equal(status.runId, null);
	assert.equal(status.state, 'idle');
	assert.equal(status.hostActive, false);
	assert.equal(status.lastAction, null);
});

test('删除扫描过的电阻后再启动，应读取最新原理图', async t => {
	const { c } = await host(t);
	const { runId } = await c.startRun('panel', { paused: true });
	await c.inputRun('R1', 'ohms', 560, runId);
	await c.stopRun('menu', runId);
	const env = createEnvironment();
	installPassives(env);
	const { board } = assembleCircuit({ ...timer, parts: timer.parts.filter(p => !['R1', 'D1'].includes(p.uid)) }, env);
	board.wires = [];
	for (const part of board.parts) Object.assign(part, { props: {}, pins: [], id: part.uid });
	c.native.rebuild = async () => { c.native.drawing = { board, sheetVersion: 'v2', instruments: [] }; };
	const next = await c.startRun('panel', { paused: true });
	assert.equal(next.sheetVersion, 'v2');
	assert.equal(c.sim.electrical.resistance.has('R1'), false);
});
