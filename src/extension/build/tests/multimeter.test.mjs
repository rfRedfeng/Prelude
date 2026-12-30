import assert from 'node:assert/strict';
import test from 'node:test';
import { meterSnapshot } from '../../src/multimeter.ts';
import { Recorder } from '../../src/signals/recorder.ts';
import { attachRecorder } from '../../src/timed-runtime.ts';

test('两台仪器独立的采集区间和测点共用一次电气求解，浮空保留未知', () => {
	const sim = {};
	const logic = new Recorder();
	const scope = new Recorder();
	const connect = (rec, net) => attachRecorder(sim, rec, [
		{ channel: 'GND', net: 'ref', label: '地' },
		{ channel: 'D0', net, label: net },
	]);
	logic.request(2);
	scope.request(1);
	connect(logic, 'sda');
	connect(scope, 'out');
	const v = new Map([['ref', 0.1], ['out', 0.1], ['sda', 2.1]]);
	sim.recorder.observe(0, v);
	v.set('out', 3.1);
	sim.recorder.observe(500, v);
	sim.recorder.advance(1e9);
	assert.equal(logic.status().segment.done, false);
	assert.deepEqual(scope.chunk(1, 0).rows.map(r => [r[0], r[1]]), [[0, 0], [500, 3]]);
	sim.recorder.observe(1.5e9, v, new Set(['sda']));
	sim.recorder.advance(2e9);
	assert.deepEqual(logic.chunk(1, 0).rows.map(r => [r[0], r[1]]), [[0, 2], [1.5e9, null]]);
	assert.equal(scope.status().segment.end, 1e9);
});

test('电表只读选定的支路与端子，不把 GPIO 总电流当支路电流，旧端子和停机无读数', () => {
	const p = { uid: 'r', ref: 'R1' };
	const board = { parts: [p], controllers: [], resistors: [p] };
	const pins = [{ id: 'p', net: 'p' }, { id: 'n', net: 'n' }];
	const sim = {
		engine: { measurements: ids => { assert.deepEqual([...ids], ['r']); return []; },
			readVoltage: (p, n) => ({ p: 3, n: 1 })[p] - ({ p: 3, n: 1 })[n] },
		cpu: { cycles: () => 80, cycles_per_us: () => 8 },
		state: { loads: [{ uid: 'r', r: 500, drop: 2, ma: 4 }] },
	};
	const query = { positive: 'n', negative: 'p', device: 'r' };
	const s = meterSnapshot(board, pins, sim, query);
	assert.equal(s.voltage, -2);
	assert.equal(s.branches[0].ma, 4);
	assert.equal(s.branches[0].drop, 2);
	assert.equal(s.us, 10);
	assert.equal(meterSnapshot(board, [], sim, query).voltage, null);
	assert.deepEqual(meterSnapshot(board, pins, sim, { device: 'gone' }).branches, []);
	assert.deepEqual(meterSnapshot(board, pins, undefined, query).branches, []);
	assert.equal(meterSnapshot(board, pins, undefined, query).voltage, null);
});

test('平均档按仿真时间积分，忽略总线边沿密度，保留负号、浮空与跨窗边界', () => {
	const p = { uid: 'lamp', ref: 'LED1' };
	const board = { parts: [p], controllers: [], resistors: [] };
	const pins = [{ id: 'p', net: 'p' }, { id: 'n', net: 'n' }];
	let clock = 0;
	let v = 2;
	const sim = {
		engine: {
			measurements: () => [{ uid: p.uid, path: 'A → K', ma: v === null ? null : v * 2, drop: v }],
			readVoltage: () => v === null ? null : -v,
		},
		cpu: { cycles: () => clock, cycles_per_us: () => 1 },
		state: { loads: [] },
	};
	const tick = (time, next) => {
		clock = time;
		v = next;
		sim.meter.observe(clock);
	};
	const query = { positive: 'n', negative: 'p', device: p.uid, average: true };
	const poll = () => meterSnapshot(board, pins, sim, query);
	assert.equal(poll().voltage, null);
	for (let i = 1; i < 10000; i++)
		tick(i, 2);
	tick(10000, 0);
	tick(49999, 0);
	assert.equal(poll().coverageUs, 49999);
	assert.equal(poll().branches[0].drop, null);
	tick(50000, 0);
	assert.equal(poll().voltage, -0.4);
	assert.equal(poll().branches[0].ma, 0.8);
	assert.equal(poll().branches[0].mw, 1.6);
	tick(55000, null);
	assert.equal(poll().voltage, -0.2);
	tick(55001, 0);
	assert.equal(poll().voltage, null);
	tick(105001, 0);
	assert.equal(poll().voltage, 0);
	assert.equal(meterSnapshot(board, pins, sim, { ...query, positive: 'p' }).coverageUs, 0);
	assert.equal(meterSnapshot(board, pins, sim, { ...query, average: false }).branches[0].ma, 0);
	assert.equal(sim.meter, undefined);
});
