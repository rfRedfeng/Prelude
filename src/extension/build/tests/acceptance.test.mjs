import assert from 'node:assert/strict';
import test from 'node:test';
import {
	installRemote,
	PROTOCOL_VERSION,
	REPLY_TOPIC_V1,
	REPLY_TOPIC_V2,
	REQUEST_TOPIC_V1,
	REQUEST_TOPIC_V2,
	respond,
	status,
} from '../../src/automation.ts';
import { sourceActive } from '../../src/source-simulation.ts';
import { convert } from '../../src/board.ts';
import { applySheetEdit, previewSheetEdit, SheetVersionMismatch } from '../../src/lab-experiment.ts';
import { computeSheetVersion, summarizeConnections } from '../../src/lab-network.ts';
import { Observation } from '../../src/observation.ts';
import { RemoteCoordinator } from '../../src/remote.ts';
import { fixture, symbols } from './fixture.mjs';

function mockWorkspace() {
	const raw = fixture();
	const board = convert(symbols(raw), raw.components, raw.wires.map(([line, net]) => ({ line, net })));
	board.pinSimulation = true;
	const calls = [];
	let runSeq = 0;
	const state = {
		runState: 'idle',
		runId: undefined,
		lastRunId: undefined,
		runControl: undefined,
		sampleSeq: 0,
		followHost: false,
		paused: false,
		closed: false,
	};
	const view = {
		schematic: { parentProjectUuid: 'p', uuid: 'frame' },
		raw,
		source: board,
		board,
		instruments: [],
		sheetVersion: 'sv1-aaaaaaaa-bbbbbbbb',
		sourceVersion: 'src-1',
		targetVersion: 'sv1-aaaaaaaa-bbbbbbbb',
		map: { direct: true, mcu: board.mcu.id, source: '', target: 'sim@p', frame: 'frame', project: 'p', bodies: [], layout: '', wires: [], wireState: '' },
		active: async () => true,
		rebuild: async () => {},
		uniqueRef: () => undefined,
		syncStatus: () => ({ direct: true, synced: true, sourceChanged: false, targetChanged: false, conflict: false, sheetVersion: 'sv1-aaaaaaaa-bbbbbbbb', differences: [] }),
		get followHost() { return state.followHost; },
	};
	const history = new Observation();
	history.bind(board, board, true);
	const workspace = {
		view,
		busy: false,
		get host() { return state.runState !== 'idle'; },
		get runState() { return state.runState; },
		get runId() { return state.runId; },
		get lastRunId() { return state.lastRunId; },
		get runControl() { return state.runControl; },
		get sampleSeq() { return state.sampleSeq; },
		get paused() { return state.paused; },
		stalled: false,
		images: new Map(),
		inputs: new Map(),
		electrical: { vdd: 3.3, resistance: new Map() },
		variations: new Map(),
		setInput: () => {},
		configure: () => ({ state: () => ({}) }),
		convert: async () => {},
		open: async () => true,
		example: async () => undefined,
		asset: async () => new Uint8Array(),
		bind: () => {},
		startRun: async (origin, options = {}) => {
			calls.push(['start', origin, options]);
			if (state.runState === 'running' || state.runState === 'paused')
				return { idempotent: true, runId: state.runId, state: state.runState, sampleSeq: state.sampleSeq };
			state.runId = `run-${++runSeq}`;
			state.runControl = origin;
			state.runState = options.paused ? 'paused' : 'running';
			state.paused = !!options.paused;
			state.sampleSeq = 1;
			return { mode: 'unified', clock: 'unified', runId: state.runId, state: state.runState, sampleSeq: state.sampleSeq, control: origin };
		},
		pauseRun: async (origin, runId) => {
			calls.push(['pause', origin, runId]);
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			state.runState = 'paused';
			state.paused = true;
			return { runId: state.runId, state: state.runState, sampleSeq: state.sampleSeq, paused: true };
		},
		resumeRun: async (origin, runId) => {
			calls.push(['resume', origin, runId]);
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			state.runState = 'running';
			state.paused = false;
			return { runId: state.runId, state: state.runState, sampleSeq: state.sampleSeq, paused: false };
		},
		stopRun: async (origin, runId) => {
			calls.push(['stop', origin, runId]);
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			state.lastRunId = state.runId;
			state.runId = undefined;
			state.runState = 'idle';
			state.paused = false;
			return { stopped: true, runId: state.lastRunId, state: 'idle' };
		},
		closePage: async () => {
			calls.push(['close_page']);
			state.closed = true;
			return { closed: true, frame: 'frame' };
		},
		advanceRun: async (us, runId) => {
			calls.push(['advance', us, runId]);
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			if (state.runState !== 'paused') throw new Error('仅允许在已暂停的统一运行中推进时间');
			if (state.followHost) throw new Error('当前由宿主时钟驱动且无法同步推进，已拒绝');
			state.sampleSeq++;
			return { mode: 'unified', clock: 'unified', runId: state.runId, state: 'paused', sampleSeq: state.sampleSeq, advancedUs: us };
		},
		debugRun: async (uid, op, core, address, runId) => {
			calls.push(['debug', uid, op, runId]);
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			return { mode: 'unified', runId: state.runId, state: state.runState, debug: { uid, op } };
		},
		inputRun: async (ref, name, value, runId) => {
			calls.push(['input', ref, name, value, runId]);
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			return { mode: 'unified', runId: state.runId, sampleSeq: state.sampleSeq };
		},
		resultRun: (_memory, runId) => {
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			return { mode: 'unified', clock: 'unified', runId: state.runId, state: state.runState, sampleSeq: state.sampleSeq };
		},
		captureRun: (ref, ms, runId) => {
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			return { runId: state.runId, sampleSeq: state.sampleSeq, ref, ms };
		},
		samplesRun: (ref, startedAt, id, index, runId) => {
			if (runId && runId !== state.runId) throw Object.assign(new Error('run mismatch'), { code: 'run_mismatch' });
			return { runId: state.runId, sampleSeq: state.sampleSeq, ref, startedAt, id, index, rows: [] };
		},
	};
	return { remote: new RemoteCoordinator(history, () => workspace), calls, state, board, view };
}

test('协议 v2 统一路由：五端共用同一 runId，actionId 幂等去重，旧 runId 拒绝', async () => {
	const { remote, calls, state } = mockWorkspace();
	const started = await remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '1', actionId: 'a1', origin: 'mcp',
		method: 'start', params: { frame: 'frame', paused: true },
	});
	assert.equal(started.mode, 'unified');
	assert.equal(started.clock, 'unified');
	assert.equal(started.runId, 'run-1');

	// Duplicate actionId with identical params returns original receipt without re-invoking startRun.
	const replay = await remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '2', actionId: 'a1', origin: 'cli',
		method: 'start', params: { frame: 'frame', paused: true },
	});
	assert.deepEqual(replay, started);
	assert.equal(calls.filter(c => c[0] === 'start').length, 1);

	// Reusing actionId with changed params is rejected as action_conflict.
	await assert.rejects(remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '2b', actionId: 'a1', origin: 'cli',
		method: 'start', params: { frame: 'frame' },
	}), { code: 'action_conflict' });

	// Different actionId while already started is idempotent and keeps runId.
	const again = await remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '3', actionId: 'a2', origin: 'panel',
		method: 'start', params: { frame: 'frame' },
	});
	assert.equal(again.idempotent, true);
	assert.equal(again.runId, 'run-1');

	// Advance works while paused & non-host-controlled.
	const stepped = await remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '4', actionId: 'a3', origin: 'cli',
		method: 'advance', params: { frame: 'frame', runId: 'run-1', us: 1000 },
	});
	assert.equal(stepped.sampleSeq, 2);

	// Stale runId rejected.
	await assert.rejects(remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '5', actionId: 'a4', origin: 'mcp',
		method: 'pause', params: { frame: 'frame', runId: 'old-run' },
	}), { code: 'run_mismatch' });

	// Host-controlled session rejects advance.
	state.followHost = true;
	await assert.rejects(remote.execute({
		protocolVersion: PROTOCOL_VERSION, id: '6', actionId: 'a5', origin: 'mcp',
		method: 'advance', params: { frame: 'frame', runId: 'run-1', us: 100 },
	}), /宿主时钟/);
	state.followHost = false;

	// Resume -> Pause -> Stop.
	await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '7', actionId: 'a6', origin: 'menu', method: 'resume', params: { frame: 'frame', runId: 'run-1' } });
	await assert.rejects(remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '8', actionId: 'a7', origin: 'cli', method: 'advance', params: { frame: 'frame', runId: 'run-1', us: 100 } }), /已暂停/);
	await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '9', actionId: 'a8', origin: 'eda', method: 'pause', params: { frame: 'frame', runId: 'run-1' } });
	const stopped = await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '10', actionId: 'a9', origin: 'cli', method: 'stop', params: { frame: 'frame', runId: 'run-1' } });
	assert.equal(stopped.stopped, true);
	assert.equal(state.runState, 'idle');

	// Idempotent stop retry with same actionId & runId succeeds before the next run starts.
	const stoppedReplay = await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '10b', actionId: 'a9', origin: 'cli', method: 'stop', params: { frame: 'frame', runId: 'run-1' } });
	assert.deepEqual(stoppedReplay, stopped);

	// Starting a second run isolates previous run's actionId for both input and stop.
	const second = await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '10c', actionId: 'a9c', origin: 'mcp', method: 'start', params: { frame: 'frame', paused: true } });
	assert.equal(second.runId, 'run-2');
	await assert.rejects(remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '10d', actionId: 'a9', origin: 'cli', method: 'stop', params: { frame: 'frame', runId: 'run-1' } }), { code: 'run_mismatch' });
	await assert.rejects(remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '10e', actionId: 'a3', origin: 'cli', method: 'advance', params: { frame: 'frame', runId: 'run-1', us: 1000 } }), { code: 'run_mismatch' });
	await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '10f', actionId: 'a9f', origin: 'cli', method: 'stop', params: { frame: 'frame', runId: 'run-2' } });

	// cancel_upload and close_page are independent actions.
	const cancelled = await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '11', actionId: 'a10', origin: 'mcp', method: 'cancel_upload', params: { frame: 'frame' } });
	assert.equal(cancelled.cancelled, true);
	assert.equal(state.closed, false);
	const closed = await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: '12', actionId: 'a11', origin: 'mcp', method: 'close_page', params: { frame: 'frame' } });
	assert.equal(closed.closed, true);
	assert.equal(state.closed, true);

	// Wrong protocolVersion rejected immediately.
	await assert.rejects(remote.execute({
		protocolVersion: 1, id: '13', method: 'start', params: { frame: 'frame' },
	}), { code: 'protocol_mismatch' });
});

test('旧协议 v1 仅允许只读 status 探测，所有写/控制命令拒写', async (t) => {
	const subs = new Map();
	const published = [];
	const prev = globalThis.eda;
	globalThis.eda = {
		sys_MessageBus: {
			subscribe: (topic, fn) => { subs.set(topic, fn); },
			publish: (topic, data) => { published.push({ topic, data }); },
		},
	};
	t.after(() => { globalThis.eda = prev; });

	const v2Calls = [];
	installRemote(async q => v2Calls.push(q), async () => ({ page: 'lab', frame: 'F1' }));

	await subs.get(REQUEST_TOPIC_V1)({ id: 's1', method: 'status', params: {} });
	assert.equal(published[0].topic, REPLY_TOPIC_V1);
	assert.equal(published[0].data.ok, true);
	assert.equal(published[0].data.protocolVersion, PROTOCOL_VERSION);
	assert.equal(published[0].data.data.legacy, true);
	assert.equal(published[0].data.data.writeBlocked, true);

	await subs.get(REQUEST_TOPIC_V1)({ id: 'w1', method: 'start', params: { frame: 'F1' } });
	assert.equal(published[1].topic, REPLY_TOPIC_V1);
	assert.equal(published[1].data.ok, false);
	assert.equal(published[1].data.code, 'protocol_mismatch');
	assert.equal(v2Calls.length, 0);

	await subs.get(REQUEST_TOPIC_V2)({ id: 'ok1', method: 'status', params: {} });
	assert.equal(v2Calls.length, 1);
	assert.equal(v2Calls[0].protocolVersion, PROTOCOL_VERSION);
	assert.equal(v2Calls[0].actionId, 'ok1');
	assert.equal(REPLY_TOPIC_V2, 'prelude-reply-v2');
});

test('图纸版本哈希确定性且随器件/导线变化而更新，连接摘要列出网络端子', () => {
	const parts = [{ id: 'p1', ref: 'U1', x: 0, y: 0, rotation: 0, mirror: false, value: 'C3', model: 'm1', pins: [{ number: '1', x: 10, y: 0 }] }];
	const wires = [{ id: 'w1', net: '3V3', line: [[10, 0, 20, 0]] }];
	const v1 = computeSheetVersion(parts, wires, []);
	const v2 = computeSheetVersion(parts, wires, []);
	assert.match(v1, /^sv1-[0-9a-f]{8}-[0-9a-f]{8}$/);
	assert.equal(v1, v2);
	const v3 = computeSheetVersion([{ ...parts[0], x: 5 }], wires, []);
	assert.notEqual(v1, v3);

	const { board } = mockWorkspace();
	const summary = summarizeConnections(board);
	assert.equal(summary.partCount, board.parts.length);
	assert.ok(Array.isArray(summary.nets) && summary.nets.length > 0);
	assert.ok(summary.nets.every(n => typeof n.name === 'string' && Array.isArray(n.pins)));
});

function createInMemorySheet(t) {
	let seq = 0;
	const components = new Map();
	const wires = new Map();
	let dropWireOnReadback = false;
	let dropArmed = false;
	const makeComp = ({ id, ref, x, y, rotation = 0, mirror = false, props = {}, pins = [] }) => ({
		id, ref, x, y, rotation, mirror, props: { ...props }, pins: pins.map(p => ({ ...p })),
		getState_PrimitiveId() { return this.id; },
		getState_ComponentType() { return 'part'; },
		getState_Designator() { return this.ref; },
		getState_X() { return this.x; },
		getState_Y() { return this.y; },
		getState_Rotation() { return this.rotation; },
		getState_Mirror() { return this.mirror; },
		getState_OtherProperty() { return { ...this.props }; },
	});
	const makePin = (p) => ({
		getState_PinNumber: () => p.number,
		getState_PinName: () => p.name ?? '',
		getState_X: () => p.x,
		getState_Y: () => p.y,
	});
	const makeWire = (id, line, net = '') => ({
		id, line, net,
		getState_PrimitiveId() { return this.id; },
		getState_Line() { return this.line; },
		getState_Net() { return this.net; },
	});
	const u1 = makeComp({
		id: 'c1', ref: 'U1', x: 100, y: 100, props: { 'Sim Model Title': 'PRV', 'Value': 'ESP32-C3' },
		pins: [{ number: '1', name: 'IO1', x: 120, y: 100 }],
	});
	components.set(u1.id, u1);
	const sheet = { getState_PrimitiveId: () => 'F1', getState_ComponentType: () => 'sheet' };
	const prev = globalThis.eda;
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'P1' }) },
		dmt_Schematic: { getAllSchematicPagesInfo: () => [{ uuid: 'F1', parentSchematicUuid: 'parent' }] },
		dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ documentType: 1, uuid: 'F1', tabId: 'sch@P1', parentProjectUuid: 'P1' }) },
		dmt_EditorControl: { getSplitScreenTree: async () => ({ tabs: [{ documentType: 1, uuid: 'F1', tabId: 'sch@P1', parentProjectUuid: 'P1' }] }) },
		lib_LibrariesList: { getSystemLibraryUuid: async () => 'sys' },
		sch_PrimitiveAttribute: { getAll: async () => [] },
		sch_PrimitiveComponent: {
			getAll: async (type) => type === 'part' ? [...components.values()] : [sheet, ...components.values()],
			getAllPrimitiveId: async (type) => type === 'sheet' ? ['F1'] : [...components.keys()],
			getAllPinsByPrimitiveId: async (id) => (components.get(id)?.pins ?? []).map(makePin),
			create: async (_ref, x, y, _sub, rotation = 0, mirror = false) => {
				const id = `c${++seq + 1}`;
				const comp = makeComp({
					id, ref: '', x, y, rotation, mirror, props: { 'Sim Model Title': 'Resistor', Value: '330Ω' },
					pins: [{ number: '1', name: '1', x: x - 10, y }, { number: '2', name: '2', x: x + 10, y }],
				});
				components.set(id, comp);
				return comp;
			},
			modify: async (id, patch) => {
				const comp = components.get(id);
				if (!comp) return false;
				if (patch.designator !== undefined) comp.ref = patch.designator;
				if (patch.otherProperty) comp.props = { ...patch.otherProperty };
				return true;
			},
			delete: async (ids) => {
				for (const id of ids) components.delete(id);
				return true;
			},
		},
		sch_PrimitiveWire: {
			getAll: async () => (dropWireOnReadback && dropArmed) ? [] : [...wires.values()],
			getAllPrimitiveId: async () => (dropWireOnReadback && dropArmed) ? [] : [...wires.keys()],
			get: async () => [],
			create: async (line, net = '') => {
				const id = `w${++seq}`;
				const w = makeWire(id, line, net);
				wires.set(id, w);
				if (dropWireOnReadback) dropArmed = true;
				return w;
			},
			delete: async (ids) => {
				for (const id of ids) wires.delete(id);
				return true;
			},
		},
	};
	t.after(() => { globalThis.eda = prev; });
	return { components, wires, u1, setDropWire: v => { dropWireOnReadback = v; dropArmed = false; } };
}

test('previewSheetEdit 与 applySheetEdit 支持活坐标接线、版本校验与失败仅撤销本次改动', async (t) => {
	const { components, wires, u1, setDropWire } = createInMemorySheet(t);
	const ops = [
		{ op: 'place', model: 'R', ref: 'R1', x: 200, y: 120, value: '470Ω' },
		{ op: 'wire', from: 'U1.1', to: 'R1.1', net: 'LED' },
		{ op: 'set_value', ref: 'R1', value: '1000Ω' },
	];
	const preview = await previewSheetEdit('P1', 'F1', ops);
	assert.equal(preview.canApply, true);
	assert.deepEqual(preview.affectedRefs, ['R1', 'U1']);
	assert.equal(components.size, 1);

	const unsafe = await previewSheetEdit('P1', 'F1', [{ op: 'remove', ref: 'U1' }]);
	assert.equal(unsafe.canApply, false);
	assert.ok(unsafe.issues.some(line => line.includes('完整恢复')));

	// Reject stale version without modifying the sheet.
	await assert.rejects(
		applySheetEdit('P1', 'F1', 'sv1-deadbeef-00000000', ops),
		e => e instanceof SheetVersionMismatch && e.code === 'sheet_version_mismatch',
	);
	assert.equal(components.size, 1);

	// Move U1 pin right before apply: applySheetEdit must read the new live coordinates.
	const p2 = await previewSheetEdit('P1', 'F1', ops);
	u1.pins[0].x = 135;
	u1.pins[0].y = 105;
	// Moving U1 changes the sheetVersion, so stale preview version must be rejected.
	await assert.rejects(
		applySheetEdit('P1', 'F1', p2.sheetVersion, ops),
		{ code: 'sheet_version_mismatch' },
	);

	// Fresh preview matches moved U1 and wires directly to the new live coordinate [135, 105].
	const p3 = await previewSheetEdit('P1', 'F1', ops);
	const applied = await applySheetEdit('P1', 'F1', p3.sheetVersion, ops);
	assert.equal(applied.applied, 3);
	assert.equal(components.size, 2);
	assert.equal(wires.size, 1);
	const [createdWire] = [...wires.values()];
	assert.deepEqual(createdWire.line[0].slice(0, 2), [135, 105]);
	const r1 = [...components.values()].find(c => c.ref === 'R1');
	assert.equal(r1.props.Value, '1000Ω');

	// Read-back failure rolls back ONLY the new component and wire created in this attempt.
	const rollbackOps = [
		{ op: 'place', model: 'R', ref: 'R2', x: 300, y: 120, value: '220Ω' },
		{ op: 'wire', from: 'R1.2', to: 'R2.1', net: 'N2' },
	];
	const p4 = await previewSheetEdit('P1', 'F1', rollbackOps);
	setDropWire(true);
	await assert.rejects(applySheetEdit('P1', 'F1', p4.sheetVersion, rollbackOps), /未能从 EDA 回读/);
	setDropWire(false);
	assert.equal(components.size, 2);
	assert.equal(wires.size, 1);
	assert.ok([...components.values()].some(c => c.ref === 'R1'));
	assert.ok(![...components.values()].some(c => c.ref === 'R2'));
});

test('半离线工程从当前文档一次读取工程、图页和标签，缺失或切换后拒绝旧身份', { timeout: 1500 }, async t => {
	const previous = globalThis.eda;
	t.after(() => { globalThis.eda = previous; });
	const page = { documentType: 1, uuid: 'f', parentProjectUuid: 'p', tabId: 'tab' };
	let active = page, reads = 0, lookups = 0;
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo() { lookups++; return new Promise(() => {}); } },
		dmt_SelectControl: { getCurrentDocumentInfo() { reads++; return active; } },
	};
	assert.deepEqual(await status(), { project: 'p', source: 'f', frame: 'f', page: 'schematic' });
	assert.equal(reads, 1);
	assert.equal(await sourceActive(page), true);
	assert.equal(reads, 2);
	for (const patch of [{ tabId: 'other' }, { parentProjectUuid: 'other' }, { uuid: 'other' }]) {
		active = { ...page, ...patch };
		assert.equal(await sourceActive(page), false);
	}
	for (active of [undefined, { ...page, uuid: '' }, { ...page, parentProjectUuid: ' ' },
		{ ...page, tabId: undefined }, { ...page, documentType: 3 }]) {
		assert.equal((await status()).page, 'other');
		assert.equal(await sourceActive(page), false);
		assert.equal(await sourceActive(active), false);
	}
	assert.equal(lookups, 0);
});

test('status 返回直接联算字段 sync，respond 附带 ActionReceipt 回执', async (t) => {
	const published = [];
	const prev = globalThis.eda;
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'p' }) },
		dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ documentType: 1, uuid: 'frame', tabId: 'tab', parentProjectUuid: 'p' }) },
		sch_PrimitiveComponent: { getAll: async () => [{ getState_ComponentType: () => 'sheet', getState_PrimitiveId: () => 'frame', getState_OtherProperty: () => undefined }] },
		sys_MessageBus: { publish: (topic, data) => published.push({ topic, data }) },
	};
	t.after(() => { globalThis.eda = prev; });
	const { remote } = mockWorkspace();
	const st = await remote.execute({ protocolVersion: PROTOCOL_VERSION, id: 'st1', method: 'status', params: {} });
	assert.equal(st.sync.direct, true);
	assert.equal(st.sync.synced, true);

	const receipt = {
		actionId: 'a99', origin: 'mcp', method: 'pause', status: 'completed',
		runId: 'run-1', state: 'paused', sampleSeq: 5, hostState: 'detached', solverState: 'paused', at: '2026-12-31T00:00:00Z',
	};
	await respond({ id: 'q99', actionId: 'a99', method: 'pause', params: {} }, async () => ({ ok: true }), REPLY_TOPIC_V2, () => receipt);
	assert.equal(published.length, 1);
	assert.deepEqual(published[0].data.receipt, receipt);
});

test('离开普通原理图后，旧页控制请求不得触发第二个运行', async () => {
	const { view, remote, calls } = mockWorkspace();
	view.active = async () => false;
	await assert.rejects(remote.execute({ protocolVersion: 2, id: 'stale', method: 'start', params: { frame: 'frame' } }), /已切换/);
	assert.deepEqual(calls, []);
});
