import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { convert } from '../../src/board.ts';
import { defaults } from '../../src/circuit.ts';
import { event, targets } from '../../src/firmware.ts';
import { runInterval } from '../../src/port-session.ts';
import { observations } from '../../src/readings.ts';
import { Recorder } from '../../src/signals/recorder.ts';
import { attachRecorder, createTimedRuntime } from '../../src/timed-runtime.ts';
import { dualBoard } from './dual-board.mjs';
import { symbols } from './fixture.mjs';

const files = [process.env.COSIM_TX_BIN, process.env.COSIM_RX_BIN];
const asset = async key => new Uint8Array(readFileSync(`dist/${key}`));
function config(options = {}, programs) {
	const raw = dualBoard(options);
	const board = convert(symbols(raw), raw.components, raw.wires.map(([line, net]) => ({ line, net })));
	board.pinSimulation = true;
	const images = new Map(board.controllers.map(({ part }) => [part.uid, programs
		? targets.bind(part, 'same.bin', programs[Number(part.ref === 'IC8')])
		: { uid: part.uid, profile: part.profile, name: 'same.bin', target: 'esp32c3', bytes: new Uint8Array() }]));
	return { board, image: images.get(board.mcu.uid), images, inputs: new Map(), electrical: defaults(), asset };
}
function release(sim) {
	sim.engine.stop();
	sim.cpu.free();
}
test('启动前检查所有镜像，后续主控引导失败时释放已创建实例', async (t) => {
	let created = 0;
	let freed = 0;
	t.mock.method(targets, 'start', async () => {
		if (created++)
			throw new Error('第二颗引导失败');
		return {
			free() { freed++; },
		};
	});
	const pair = config();
	const wrong = new Map(pair.images).set('instance-IC8', pair.image);
	await assert.rejects(createTimedRuntime({ ...pair, images: undefined }), /IC8/);
	await assert.rejects(createTimedRuntime({ ...pair, images: wrong }), /IC8/);
	assert.equal(created, 0);
	await assert.rejects(createTimedRuntime(pair), /第二颗引导失败/);
	assert.equal(freed, 1);
});

function chips(t, tick = false) {
	const seen = [];
	t.mock.method(targets, 'start', async (part) => {
		const tx = part.ref === 'U9';
		let now = 0;
		let values = 0;
		let mirror = false;
		return {
			cycles: () => now,
			cycles_per_us: () => 160,
			pad: (io) => {
				const driven = (tx && io === 5) || (!tx && io === 7);
				const high = tx ? now >= 5 && now < (tick ? 6 : 10) : mirror;
				return { high: driven && high, low: driven && !high };
			},
			receive: (levels) => { values = levels.get(6) ? 64 : 0; },
			tickOne: tick ? function () { return this.run(now + 1); } : undefined,
			run(boundary) {
				if (tick && boundary === now)
					return 0;
				assert.equal(boundary, now + 1);
				now++;
				if (tx)
					return now === 5 || now === (tick ? 6 : 10) ? event.pads : 0;
				const high = !!(values & 64);
				if (mirror !== high) {
					seen.push([now, high]);
					mirror = high;
					return event.pads;
				}
				return 0;
			},
			uart: () => part.ref,
			free() {},
		};
	});
	return seen;
}

// An editor interval can yield at its wall-clock budget, even between two
// adjacent simulated edges. Resume to the exact cycle before sampling.
function advanceCycles(sim, cycles) {
	const end = sim.cpu.cycles() + cycles;
	const perStep = sim.engine.stepUs * sim.engine.clock.mhz;
	while (sim.cpu.cycles() < end) {
		const before = sim.cpu.cycles();
		runInterval(sim, (end - before) / perStep, false);
		assert.ok(sim.cpu.cycles() > before);
	}
	assert.equal(sim.cpu.cycles(), end);
}

test('多主控优化保留单周期脉冲和同一周期的收发变化', async (t) => {
	const seen = chips(t, true);
	for (const reverse of [false, true]) {
		const sim = await createTimedRuntime(config({ reverse }));
		try {
			advanceCycles(sim, 20);
			assert.deepEqual(seen.splice(0), [[6, true], [7, false]]);
		}
		finally { release(sim); }
	}
});

test('同周期先执行后统一回读，模拟电路决定第二颗主控下一周期输入', async (t) => {
	const seen = chips(t);
	for (const reverse of [false, true]) {
		const sim = await createTimedRuntime(config({ reverse }));
		try {
			advanceCycles(sim, 5);
			assert.deepEqual(seen, []);
			const [tx, rx] = ['U9', 'IC8'].map(ref => sim.engine.clock.processors.find(p => p.binding.part.ref === ref));
			assert.ok(Math.abs(tx.ports.get(5).ma - 3300 / 11030) < 1e-6);
			assert.ok(Math.abs(rx.ports.get(6).volts - 33000 / 11030) < 1e-6);
			assert.equal(rx.ports.get(6).ma, 0);
			assert.equal(tx.console.raw, 'U9');
			assert.equal(rx.console.raw, 'IC8');
			advanceCycles(sim, 6);
			assert.deepEqual(seen.splice(0), [[6, true], [11, false]]);
		}
		finally { release(sim); }
	}
	const sim = await createTimedRuntime(config({ load: '100' }));
	try {
		advanceCycles(sim, 12);
		assert.deepEqual(seen, []);
	}
	finally { release(sim); }
});

if (process.env.COSIM_TEST_INTEGRATED && files.every(Boolean)) {
	const programs = files.map(f => readFileSync(f));
	test('保留已停止的双主控会话，时钟、单步和 I²C 都不能继续访问旧 Wasm', async () => {
		const sim = await createTimedRuntime(config({}, programs));
		const { clock } = sim.engine;
		assert.equal(clock.processors.length, 2);
		runInterval(sim, 10, false);
		release(sim);
		release(sim);
		assert.throws(() => clock.run(0, 1), /已停止/);
		for (const { cpu } of clock.processors) {
			assert.equal(cpu.tickOne, undefined);
			assert.throws(() => cpu.run(1), /处理器已释放/);
			assert.throws(() => cpu.i2c.start(), /控制器已释放/);
			assert.equal(cpu.i2c.next, Infinity);
		}
	});

	if (process.env.COSIM_STRESS) {
		test('双主控连续启停 20 次，即使旧窗口仍保留会话也应解除所有 Wasm 内存引用', async (t) => {
			const retained = [];
			const memories = [];
			const cfg = config({}, programs);
			for (let i = 0; i < 20; i++) {
				const sim = await createTimedRuntime(cfg);
				try {
					assert.equal(sim.cpu.cycles(), 0);
					runInterval(sim, 10, false);
					for (const { cpu } of sim.engine.clock.processors) {
						memories.push(new WeakRef(cpu.io.memory));
						assert.equal(cpu.cycles(), sim.cpu.cycles());
					}
				}
				finally { release(sim); }
				if (i % 4 === 0)
					retained.push(sim);
			}
			for (const sim of retained) {
				for (const { cpu } of sim.engine.clock.processors) {
					assert.equal(cpu.tickOne, undefined);
					assert.throws(() => cpu.io, /已释放/);
					assert.throws(() => cpu.i2c.start(), /已释放/);
				}
			}
			// WeakRef retention is a diagnostic only. Correctness must not
			// depend on a particular engine's garbage collection schedule.
			if (globalThis.gc) {
				for (let i = 0; i < 3; i++) {
					await new Promise(resolve => setImmediate(resolve));
					globalThis.gc();
				}
				t.diagnostic(JSON.stringify({ held: retained.length, total: memories.length, alive: memories.filter(r => r.deref()).length }));
			}
			assert.equal(retained.length, 5);
		});
	}

	async function record(options, stride) {
		const sim = await createTimedRuntime(config(options, programs));
		try {
			const recorder = new Recorder();
			attachRecorder(sim, recorder, ['GND', 'tx', 'rx', 'mirror', 'long'].map((net, n) => ({
				net,
				label: net,
				channel: n ? `D${n - 1}` : 'GND',
			})));
			recorder.request(1);
			while (sim.cpu.cycles() < 160000)
				runInterval(sim, Math.min(stride, (160000 - sim.cpu.cycles()) / 1600), false);
			const { segment } = recorder.status();
			assert.ok(segment.done && !segment.full && segment.count < (options.capacitor ? 5000 : 512));
			assert.ok(sim.engine.clock.processors.every(p => p.cpu.cycles() === 160000));
			const rows = [];
			for (let i = 0; i * 512 < segment.count; i++)
				rows.push(...recorder.chunk(segment.id, i).rows);
			assert.equal(rows.length, segment.count);
			return rows;
		}
		finally { release(sim); }
	}
	test('真实双 C3 固件优化前后逐点一致，包含 RC 滤波和输出争用', async (t) => {
		const cases = [{}, { capacitor: '100nF' }, { conflict: true, wire: false }];
		const optimized = [];
		for (const opt of cases)
			optimized.push(await record(opt, 33));
		const original = targets.start.bind(targets);
		t.mock.method(targets, 'start', async (...args) => {
			const cpu = await original(...args);
			assert.equal(typeof cpu.tickOne, 'function');
			cpu.tickOne = undefined;
			return cpu;
		});
		for (const [i, opt] of cases.entries())
			assert.deepEqual(await record(opt, 33), optimized[i]);
	});
	test('两份独立 C3 镜像只经 IO5、电阻网络和 IO6 传输，接收端提取长脉冲', async (t) => {
		const rows = await record({}, 37);
		assert.deepEqual(await record({ reverse: true }, 11), rows);
		const highs = (trace, slot) => trace.filter((row, i) => row[slot] >= 2.475 && !(trace[i - 1]?.[slot] >= 2.475));
		const tx = highs(rows, 1);
		const rx = highs(rows, 2);
		const mirrors = highs(rows, 3);
		const long = highs(rows, 4);
		t.diagnostic(JSON.stringify({ tx, rx, mirrors, long }));
		assert.ok(tx.length >= 2);
		assert.equal(rx.length, tx.length);
		assert.equal(mirrors.length, tx.length);
		assert.ok(mirrors.every((r, i) => r[0] > tx[i][0]));
		assert.equal(long.length, 1);
		assert.ok(long[0][0] > tx[1][0]);
		for (const fault of [{ wire: false }, { load: '100' }]) {
			const bad = await record(fault, 29);
			assert.equal(highs(bad, 1).length, tx.length);
			assert.equal(highs(bad, 2).length + highs(bad, 3).length + highs(bad, 4).length, 0);
		}
	});
	test('100 nF 改变跨主控接收时刻，短脉冲被滤掉，长脉冲仍被固件读到', async () => {
		const raw = await record({}, 29);
		const rc = await record({ capacitor: '100nF' }, 29);
		const highs = (rows, slot) => rows.filter((row, i) => row[slot] >= 2.475 && !(rows[i - 1]?.[slot] >= 2.475));
		assert.equal(highs(rc, 1).length, 3);
		assert.equal(highs(rc, 2).length, 1);
		assert.equal(highs(rc, 3).length, 1);
		const delayUs = (highs(rc, 3)[0][0] - highs(raw, 1)[1][0]) / 1e6;
		assert.ok(delayUs > 120 && delayUs < 180, String(delayUs));
		assert.ok(rc.some(row => row[1] > 3 && row[2] > 1 && row[2] < 2));
		assert.ok(rc.some(row => row[1] < 0.5 && row[2] > 2));
	});
	test('两颗真实固件反向驱动同一网络，电流符号相反且过渡电压不冒充有效电平', async () => {
		const sim = await createTimedRuntime(config({ conflict: true, wire: false }, programs));
		try {
			const end = 390 * 160;
			while (sim.cpu.cycles() < end)
				runInterval(sim, (end - sim.cpu.cycles()) / 1600, false);
			const result = observations(sim);
			const pin = (ref, io) => result.controllers.find(p => p.ref === ref).pins.find(p => p.io === io);
			const tx = pin('U9', 5);
			const rx = pin('IC8', 7);
			assert.ok(Math.abs(tx.volts - 1.65) < 1e-6 && tx.volts === rx.volts);
			assert.ok(Math.abs(tx.ma - 55) < 1e-6 && Math.abs(rx.ma + 55) < 1e-6);
			assert.equal(tx.high, null);
			assert.equal(rx.quality, 'transition');
			assert.match(result.warnings.join(' '), /反向驱动/);
		}
		finally { release(sim); }
	});
}
