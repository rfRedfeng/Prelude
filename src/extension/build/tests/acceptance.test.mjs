import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { Acceptance } from '../../src/acceptance.ts';
import { convert } from '../../src/board.ts';
import { event, targets } from '../../src/firmware.ts';
import { fixture, symbols } from './fixture.mjs';

function page(raw = fixture()) {
	const board = convert(symbols(raw), raw.components, raw.wires.map(([line, net]) => ({ line, net })));
	board.pinSimulation = true;
	const view = {
		raw,
		source: board,
		map: { mcu: board.mcu.id, source: 'sch', target: 'sim@p', frame: 'frame', project: 'p' },
		active: async () => true,
		rebuild: async () => {
			view.board = board;
		},
		start: () => assert.fail('不得伪造原生启动'),
		renderOutputs: () => assert.fail('不得驱动原生帧'),
	};
	const image = { uid: board.mcu.uid, profile: board.mcu.profile, name: 'arbitrary.bin', target: 'esp32c3', bytes: new Uint8Array() };
	return { view, image, clock: new Acceptance() };
}

// CPU test double only. The GPIO input, switches, nonlinear diode, load and
// controller clock all run through the production electrical engine.
function mockChip(t) {
	let cycles = 0;
	let high = false;
	let frees = 0;
	const cpu = {
		cycles: () => cycles,
		cycles_per_us: () => 160,
		pad: io => ({ high: io === 4 && high, low: io === 4 && !high }),
		receive: (levels) => { high = levels.get(0); },
		run: (end) => {
			cycles = end;
			return event.pads;
		},
		uart: () => 'I (0) APP: ready\n'.repeat(60),
		free: () => { frees++; },
	};
	t.mock.method(targets, 'start', async () => cpu);
	return () => frees;
}

test('独立验收拒绝缺失绑定、错误固件、未回读的接线及原生运行中的图页', async () => {
	const { view, image, clock } = page();
	assert.throws(() => clock.result(), /未启动/);
	assert.throws(() => clock.set('K1', 'closed', 1), /未启动/);
	await assert.rejects(clock.advance(1), /未启动/);
	await assert.rejects(clock.start(undefined, image), /绑定/);
	await assert.rejects(clock.start({ ...view, connected: true }, image), /Prelude/);
	await assert.rejects(clock.start(view, { ...image, uid: 'wrong' }), /不匹配/);
	view.rebuild = async () => {
		throw new Error('导线变化');
	};
	await assert.rejects(clock.start(view, image), /导线变化/);
	assert.equal(clock.running, false);
});

test('只按命令推进，按真实位号设置开关，电压与灯体联动，日志有界', async (t) => {
	const { view, image, clock } = page();
	const freed = mockChip(t);
	const initial = await clock.start(view, image);
	assert.equal(initial.clock, 'independent');
	assert.equal(initial.us, 0);
	await assert.rejects(clock.start(view, image), /已经启动/);
	for (const us of [Number.NaN, -5, 0, 0.1, 250001])
		await assert.rejects(clock.advance(us), /250000/);
	assert.throws(() => clock.set('K1', 'closed', 2), /开关/);
	assert.throws(() => clock.set('K3', 'closed', 1), /找不到/);
	assert.equal((await clock.advance(1)).leds[0].lit, false);
	clock.set('K1', 'closed', 1);
	clock.set('K1', 'closed', 1);
	const result = await clock.advance(250000);
	assert.equal(result.us, 250001);
	assert.equal(result.advancedUs, 250000);
	assert.ok(result.switches[0].closed);
	assert.ok(result.leds[0].lit && result.leds[0].ma > 3);
	assert.ok(result.pins.find(p => p.io === 4).volts > 3);
	assert.equal(result.log.length, 40);
	clock.set('K1', 'closed', 0);
	assert.equal((await clock.advance(40)).leds[0].lit, false);
	clock.stop();
	clock.stop();
	assert.equal(freed(), 1);
	assert.equal(clock.running, false);
});

test('推进期间停止、并发推进或切页不会继续执行已释放的 CPU', async (t) => {
	const { view, image, clock } = page();
	const freed = mockChip(t);
	await clock.start(view, image);
	const advancing = clock.advance(200);
	const other = clock.advance(30);
	clock.stop();
	await assert.rejects(other, /正在推进/);
	await assert.rejects(advancing, /停止/);
	await clock.start(view, image);
	view.active = async () => false;
	await assert.rejects(clock.advance(50), /离开/);
	assert.equal(clock.running, false);
	assert.equal(freed(), 2);
});

const source = process.env.COSIM_THERMAL_PAGE;
const asset = async name => new Uint8Array(readFileSync(`dist/${name}`));
if (source && existsSync('dist/c3.wasm') && existsSync('dist/thermal.bin')) {
	test('真实 C3 镜像在独立验收时钟下通过逐位 I²C 读取 SHT31 并控制 GPIO7', async () => {
		const { view, image, clock } = page(JSON.parse(readFileSync(source)).data);
		const sensor = view.source.sensors[0];
		image.bytes = await asset('thermal.bin');
		await clock.start(view, image, asset, new Map());
		try {
			assert.throws(() => clock.set(sensor.ref, 'temperature', 900), /范围/);
			for (const [value, lit] of [[22.5, false], [32, true], [27, false]]) {
				clock.set(sensor.ref, 'temperature', value);
				const state = await clock.advance(220000);
				assert.equal(state.advancedUs, 220000);
				assert.equal(state.leds[0].lit, lit);
				assert.equal(state.pins.find(p => p.io === 7).high, lit);
				assert.ok(state.sensor.reads > 0);
				assert.ok(state.log.some(l => l.includes(`THERMO: T=${value.toFixed(2)} C GPIO7=${Number(lit)}`)));
			}
		}
		finally { clock.stop(); }
	});
}
