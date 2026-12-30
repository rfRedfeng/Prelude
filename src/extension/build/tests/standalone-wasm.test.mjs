import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { adjustLoad } from '../../src/adjustments.ts';
import { convert } from '../../src/board.ts';
import { PortEngine } from '../../src/port-engine.ts';
import { runInterval } from '../../src/port-session.ts';
import { Simulation } from '../../src/session.ts';
import { standalonePlan } from '../../src/standalone.ts';
import { fixture, symbols } from './fixture.mjs';

// Use the real compatibility kernel. Only the C3 port writes and clock are
// controlled here. Full firmware and the editor bus are tested in package.test.
const dir = process.env.COSIM_SIMULIDE_DIR;
const wasmTest = dir ? test : test.skip;
const io4 = 1 << 4;
const io5 = 1 << 5;

function schematic({ pads, ...loads }) {
	const page = fixture();
	const lines = new Map();
	page.parts = page.parts.filter(({ pos: [ref] }) => ref === 'U9' || Object.hasOwn(loads, ref));
	page.components = Object.fromEntries(page.parts.map(p => [p.uid, page.components[p.uid]]));
	for (const { uid, pos: [ref, , , pins] } of page.parts) {
		const { pinInfoMap, props } = page.components[uid];
		const nets = ref === 'U9' ? ['3V3', '3V3', ...pads] : loads[ref];
		if (ref.startsWith('R'))
			props.Value = `${nets[2]}Ω`;
		for (const [number, , x, y] of pins) {
			const name = ref === 'U9' && ['9', '19'].includes(number) ? 'GND' : nets[Number(number) - 1] || '';
			if (!name || name === 'GND' || name === '3V3') {
				pinInfoMap[number].net = name;
				continue;
			}
			if (!lines.has(name))
				lines.set(name, { net: `wire-${lines.size}`, row: 40 + 10 * lines.size, line: [] });
			const { net, row, line } = lines.get(name);
			pinInfoMap[number].net = net;
			if (line.length)
				line.push(line.at(-2), row, x, row);
			line.push(x, y, x, row);
		}
	}
	const board = convert(symbols(page), page.components, [...lines.values()].map(({ net, line }) => ({ net, line })));
	board.portSimulation = true;
	return board;
}

async function start(t, circuit) {
	const board = schematic(circuit);
	const plan = standalonePlan(board);
	const { default: init } = await import(pathToFileURL(resolve(dir, 'sim.mjs')).href);
	const kernel = await init({ wasmBinary: readFileSync(resolve(dir, 'sim.wasm')), print() {}, printErr() {} });
	const image = new Uint8Array(48);
	image.set([0xE9, 1]);
	image[12] = 5;
	image[47] = 0xEF;
	const inputs = new Map();
	let cycles = 0;
	const cpu = {
		out: 0,
		enabled: 0,
		cycles: () => cycles,
		cycles_per_us: () => 160,
		faulted: () => false,
		gpio_state: () => [cpu.out, 0, cpu.enabled],
		gpio_set_input: (io, high) => inputs.set(io, high),
		load_default_rom() {},
		load_firmware() {},
		run_until(n) {
			cycles += n;
			return '';
		},
	};
	const engine = new PortEngine(kernel, cpu, image, plan);
	t.after(() => engine.stop());
	const sim = new Simulation(board, cpu, image, undefined, engine);
	const step = (enabled = 0, out = 0) => {
		inputs.clear();
		cpu.enabled = enabled;
		cpu.out = out;
		runInterval(sim, 1);
	};
	const load = ref => sim.state.loads.find(row => row.uid === `instance-${ref}`);
	return { sim, engine, step, load, inputs };
}

function near(actual, expected, tolerance = 0.001) {
	assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < tolerance, `${actual} ≈ ${expected}`);
}

wasmTest('独立页 · 单根 GPIO 无外接负载，释放后没有伪造的低电平', async (t) => {
	const { engine, step, inputs } = await start(t, { pads: ['out'] });
	step(io4, io4);
	near(engine.levels.get(4).volts, 3.3);
	near(engine.levels.get(4).ma, 0);
	assert.equal(engine.levels.get(4).quality, 'valid');
	step();
	assert.equal(engine.levels.get(4).volts, null);
	assert.equal(engine.levels.get(4).quality, 'floating');
	assert.equal(inputs.has(4), false);
	assert.equal(engine.elapsedPs, 20000000);
});

wasmTest('独立页 · 两个 GPIO 直连可以互读，反向推挽冲突不能再推进', async (t) => {
	const { engine, step, inputs } = await start(t, { pads: ['bus', 'bus'] });
	step(io4, io4);
	assert.equal(inputs.get(5), true);
	near(engine.levels.get(5).volts, 3.3);
	step(io5);
	assert.equal(inputs.get(4), false);
	near(engine.levels.get(4).volts, 0);
	const before = engine.elapsedPs;
	assert.throws(() => step(io4 | io5, io4), /冲突|短路/);
	assert.equal(engine.elapsedPs, before);
});

wasmTest('独立页 · 串并联分流、中点及反向电阻的符号随调阻一起更新', async (t) => {
	const { engine, sim, step, load } = await start(t, {
		pads: ['out', 'tap'],
		R1: ['tap', 'out', 200],
		R2: ['tap', 'GND', 400],
		R9: ['out', 'GND', 1000],
	});
	for (const r of [400, 1000]) {
		if (r !== 400)
			adjustLoad(sim, 'instance-R2', r);
		step(io4, io4);
		const out = 3.3 / (1 + 30 / (200 + r) + 30 / 1000);
		const tap = out * r / (200 + r);
		near(engine.levels.get(4).volts, out);
		near(engine.levels.get(5).volts, tap);
		near(load('R1').drop, tap - out);
		near(load('R1').ma, -1000 * tap / r);
		near(load('R2').ma, 1000 * tap / r);
		near(load('R9').ma, out);
		near(engine.levels.get(4).ma, load('R9').ma + load('R2').ma);
	}
});

wasmTest('独立页 · 低有效 LED 与上拉并联，独立电源灯不计入端口总电流', async (t) => {
	const { sim, engine, step, load } = await start(t, {
		pads: ['sink'],
		R1: ['3V3', 'anode', 510],
		D3: ['sink', 'anode'],
		R9: ['3V3', 'sink', 1000],
		R2: ['3V3', 'power', 510],
		D7: ['GND', 'power'],
	});
	step(io4);
	const power = sim.state.currents.get('instance-D7');
	assert.ok(power > 0);
	const rows = engine.measurements(new Set(['instance-D3']));
	assert.equal(rows.length, 1);
	assert.equal(rows[0].path, 'A → K');
	assert.equal(rows[0].uid, 'instance-D3');
	assert.ok(rows[0].ma > 0);
	near(rows[0].ma, load('R1').ma);
	near(rows[0].drop, 3.3 - load('R1').drop - engine.levels.get(4).volts);
	near(engine.levels.get(4).ma, -load('R9').ma - rows[0].ma);
	near(load('R2').ma, power);
	step(io4, io4);
	near(sim.state.currents.get('instance-D3'), 0);
	near(sim.state.currents.get('instance-D7'), power);
	near(engine.levels.get(4).ma, 0);
});

wasmTest('独立页 · 两个 LED 共用一只电阻，每条支路仍有单独电流', async (t) => {
	const { engine, step, load } = await start(t, {
		pads: ['out'],
		R1: ['out', 'lamps', 330],
		D3: ['GND', 'lamps'],
		D7: ['GND', 'lamps'],
	});
	step(io4, io4);
	const rows = engine.measurements();
	assert.deepEqual(rows.map(row => row.ref).sort(), ['D3', 'D7']);
	assert.ok(rows.every(row => row.ma > 0));
	near(rows[0].ma + rows[1].ma, load('R1').ma);
	near(engine.levels.get(4).ma, load('R1').ma);
});

wasmTest('独立页 · 分压落入过渡区保留模拟读数，不注入数字电平', async (t) => {
	const { inputs, engine, step, load } = await start(t, {
		pads: ['tap'],
		R1: ['3V3', 'tap', 1000],
		R2: ['tap', 'GND', 1000],
	});
	step();
	near(engine.levels.get(4).volts, 1.65);
	assert.equal(engine.levels.get(4).quality, 'transition');
	near(load('R1').ma, 1.65);
	near(load('R2').ma, 1.65);
	assert.equal(inputs.has(4), false);
});

wasmTest('独立页 · LED 直连时亮度超量程不能中断求解或截断电流，释放后测量失效', async (t) => {
	const { engine, step, inputs } = await start(t, { pads: ['out'], D3: ['GND', 'out'] });
	// The optical channel is one sample behind the wire. Its raw level may
	// exceed 255. Keep the electrical reading separate from display scaling.
	step(io4, io4);
	step(io4, io4);
	const [led] = engine.measurements();
	assert.equal(engine.lightSamples.get(led.uid)[1], '255');
	assert.ok(led.ma > 20);
	near(led.ma, engine.levels.get(4).ma);
	near(led.drop, engine.levels.get(4).volts);
	step();
	assert.equal(inputs.has(4), false);
	const [released] = engine.measurements();
	assert.equal(released.drop, null);
	assert.equal(released.ma, null);
});

wasmTest('独立页 · 0 Ω 跳线跨网传递开关状态，切换触点本身不推进时钟', async (t) => {
	const { sim, engine, inputs, step } = await start(t, {
		pads: ['sense', 'key'],
		R1: ['sense', 'key', 0],
		R9: ['3V3', 'sense', 10000],
		K1: ['key', 'key', 'GND', 'GND'],
	});
	step();
	for (const high of [false, true]) {
		assert.equal(inputs.get(4), !high);
		assert.equal(inputs.get(5), !high);
		const before = engine.elapsedPs;
		sim.toggle('instance-K1');
		assert.equal(engine.elapsedPs, before);
		step();
		assert.equal(inputs.get(4), high);
		assert.equal(inputs.get(5), high);
		for (const [io, net] of sim.board.gpio)
			near(engine.nodes.get(net), engine.levels.get(io).volts);
	}
});

wasmTest('独立页 · 开关闭合后经跳线短接电源时拒绝继续', async (t) => {
	const { sim, engine, step } = await start(t, {
		pads: ['signal'],
		R1: ['3V3', 'rail', 0],
		K1: ['rail', 'rail', 'GND', 'GND'],
	});
	step(io4, io4);
	const before = engine.elapsedPs;
	assert.throws(() => {
		sim.toggle('instance-K1');
		step(io4, io4);
	}, /短路|短接/);
	assert.equal(engine.elapsedPs, before);
});

wasmTest('独立页 · 直接接电源和地的输入按端子反馈，反向输出在推进前拦截', async (t) => {
	const { engine, step, inputs } = await start(t, { pads: ['3V3', 'GND'] });
	step();
	assert.equal(inputs.get(4), true);
	assert.equal(inputs.get(5), false);
	near(engine.levels.get(4).volts, 3.3);
	near(engine.levels.get(5).volts, 0);
	const before = engine.elapsedPs;
	assert.throws(() => step(io4), /冲突|短路/);
	assert.equal(engine.elapsedPs, before);
});
