import assert from 'node:assert/strict';
import test from 'node:test';
import { convert } from '../../src/board.ts';
import { defaults } from '../../src/circuit.ts';
import { targets } from '../../src/firmware.ts';
import { runInterval } from '../../src/port-session.ts';
import { Network } from '../../src/signals/network.ts';
import { processors } from '../../src/signals/processor-port.ts';
import { solvers } from '../../src/signals/solver.ts';
import { createTimedRuntime } from '../../src/timed-runtime.ts';
import { dualBoard } from './dual-board.mjs';
import { symbols } from './fixture.mjs';

test('两颗 MCU 可各选引擎，共用一个注入的电路后端，无需提供 I²C 或寄存器接口', async () => {
	const raw = dualBoard();
	const board = convert(symbols(raw), raw.components, raw.wires.map(([line, net]) => ({ line, net })));
	board.pinSimulation = true;
	const bytes = new Uint8Array(48);
	bytes.set([0xE9, 1]);
	bytes[12] = 5;
	bytes[47] = 0xEF;
	const images = new Map(board.controllers.map(({ part }) => [part.uid, targets.bind(part, 'program.bin', bytes)]));
	const engines = new Map();
	const released = [];
	const samples = new Map();
	let created = 0;
	let disposed = 0;
	let advances = 0;
	for (const { part } of board.controllers) {
		const id = `test.${part.ref}`;
		engines.set(part.uid, id);
		const engine = {
			id,
			supports: target => target === 'esp32c3',
			async boot(target, data) {
				assert.equal(target, 'esp32c3');
				assert.equal(data, bytes);
				let now = 0;
				return {
					cycles_per_us: () => 48,
					cycles: () => now,
					uart: () => '',
					run: (t) => {
						now = t;
						return 0;
					},
					pad: io => ({ high: part.ref === 'U9' && io === 5, low: false, outputOhms: 60 }),
					receive: (logic, volts, vdd) => {
						samples.set(part.ref, [logic.get(6), volts.get(6), vdd]);
					},
					free: () => released.push(id),
				};
			},
		};
		processors.register(engine);
		assert.throws(() => processors.register(engine), /重复/);
		assert.throws(() => processors.get(id, 'esp32s3'), /不支持/);
	}
	const solver = 'test.instrumented';
	solvers.register(solver, (source, settings, mhz) => {
		created++;
		assert.equal(source, board);
		assert.equal(mhz, 48);
		const net = new Network(source, settings, mhz);
		const advance = net.advance.bind(net);
		net.advance = (t) => {
			advances++;
			advance(t);
		};
		net.dispose = () => disposed++;
		return net;
	});
	assert.throws(() => solvers.register(solver, () => ({})), /重复/);
	const args = { board, image: images.get(board.mcu.uid), images, inputs: new Map(), electrical: defaults(), asset: () => assert.fail(), engines, solver };
	await assert.rejects(createTimedRuntime({ ...args, solver: 'missing' }), /未安装/);
	await assert.rejects(createTimedRuntime({ ...args, engines: new Map([['wrong', 'test.U9']]) }), /不属于/);
	assert.equal(created, 0);
	const sim = await createTimedRuntime(args);
	try {
		runInterval(sim, 1, false);
		assert.equal(created, 1);
		assert.ok(advances > 0);
		const [bit, volts, vdd] = samples.get('IC8');
		assert.equal(bit, true);
		assert.equal(vdd, 3.3);
		assert.ok(Math.abs(volts - vdd * 10000 / 11060) < 1e-6);
	}
	finally {
		sim.engine.stop();
		sim.engine.stop();
		sim.cpu.free();
	}
	assert.equal(disposed, 1);
	assert.deepEqual(released.sort(), [...engines.values()].sort());
});
