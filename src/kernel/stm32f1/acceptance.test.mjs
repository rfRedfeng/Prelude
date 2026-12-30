import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decode } from '../../core/measurement/decode.mjs';
import { checkProcessor } from '../contract.mjs';
import { processors } from '../../extension/src/signals/processor-port.ts';
import { Recorder } from '../../core/measurement/recorder.ts';
import { targets } from '../../extension/src/firmware.ts';
import { advance, schematic, startWith } from './fixture.mjs';
import { device, target } from './target.ts';
import { instantiate } from '../../lab/stm32-f1/instantiate.mjs';
import { stm32f103 } from './index.ts';
import { describeEngine, installBackend, installProcessor } from '../sdk.ts';

const lab = new URL('../../lab/stm32-f1/', import.meta.url);
const asset = async file => new Uint8Array(await readFile(new URL(file, lab)));
const start = (...args) => startWith(asset, ...args);

const pkg = stm32f103(instantiate);
installProcessor(pkg);

async function setup(t, ...args) {
	const sim = await start(...args);
	t.after(() => { sim.engine.stop(); sim.cpu.free(); });
	return sim;
}

function capture(sim) {
	const recorder = sim.recorder = new Recorder();
	recorder.begin([{ channel: 'GND', net: 'GND' }, { channel: 'D0', net: 'SDA' }, { channel: 'D1', net: 'SCL' }]);
	recorder.request(35);
	return () => {
		const segment = recorder.status().segment;
		assert.ok(segment.done && !segment.full);
		const rows = [];
		for (let i = 0; rows.length < segment.count; i++)
			rows.push(...recorder.chunk(segment.id, i).rows);
		return decode(rows, segment.end, { protocol: 'i2c', x: 1, y: 2, threshold: 1.65 })
			.map(f => [f.label, f.data, f.check]);
	};
}

test('PA0 按键输入 → PA5 负载电流，两个 Wasm 隔离，断线无效', async t => {
	const a = await setup(t, 'button');
	const b = await setup(t, 'button', { load: '1000' });
	const c = await setup(t, 'button', { key: 'BROKEN' });
	assert.equal(advance(a, 30), 0);
	a.engine.setContact('SW1', true);
	const ma = advance(a, 30);
	assert.ok(ma > 3.5 && ma < 3.53);
	assert.ok(a.state.ports.get(0).volts > 3.29);
	assert.equal(advance(b, 50), 0);
	b.engine.setContact('SW1', true);
	const less = advance(b, 50);
	assert.ok(less > 1.2 && less < 1.3);
	assert.equal(advance(a, 10), ma);
	c.engine.setContact('SW1', true);
	assert.equal(advance(c, 30), 0);
	a.engine.setContact('SW1', false);
	assert.equal(advance(a, 30), 0);
	t.diagnostic(JSON.stringify({ mA330: ma, mA1000: less }));
});

test('PB6/PB7 开漏读 SHT31，独立电压解码和固件 CRC，30 → 28 → 30 °C', async t => {
	const sim = await setup(t, 'thermal');
	const frames = capture(sim);
	for (const temperature of [30, 28, 30]) {
		assert.ok(sim.sensor.model.set('temperature', temperature));
		const before = sim.sensor.reads;
		const ma = advance(sim, 35000);
		assert.ok(sim.sensor.reads >= before + 2);
		assert.ok(temperature === 30 ? ma > 3.5 : ma === 0);
		t.diagnostic(JSON.stringify({ temperature, ma, reads: sim.sensor.reads }));
	}
	const pair = frames().slice(0, 2);
	t.diagnostic(JSON.stringify(pair));
	assert.deepEqual(pair, [
		['0x44 写 ACK', '2C 06', 'A A A'],
		['0x44 读 ACK', '6D B6 8D 73 33 01', 'A A A A A A N'],
	]);
});

for (const [label, wiring] of [
	['SDA 断线', { sda: 'UNCONNECTED' }],
	['ADDR 改为 0x45', { addr: '3V3' }],
	['SCL 和 SDA 接反', { scl: 'SDA', sda: 'SCL' }],
]) {
	test(label + ' 无有效新读数，灯灭，主控探头记录 NACK', async t => {
		const sim = await setup(t, 'thermal', wiring);
		const frames = capture(sim);
		sim.sensor.model.set('temperature', 30);
		assert.equal(advance(sim, 35000), 0);
		assert.equal(sim.sensor.reads, 0);
		assert.ok(frames().some(f => f[0] === '0x44 写 NACK'));
	});
}

test('断供、错误架构和损坏的复位向量必须失败', async () => {
	await assert.rejects(start('button', { supply: '' }), /3V3/);
	const board = schematic('button');
	for (const [pos, value] of [[0, 0x20005008], [4, 0x8000008], [4, 0x8010001]]) {
		const file = await asset('button.bin');
		new DataView(file.buffer).setUint32(pos, value, true);
		assert.throws(() => targets.bind(board.mcu, 'bad.bin', file), /栈顶|复位向量/);
	}
	await assert.rejects(start('button', {}, new Map([['U1', 'esp32sim']])), /不支持/);
});

test('通用主控契约及同一目标按 UID 更换实现', async t => {
	const { mcu } = schematic('button');
	const image = targets.bind(mcu, 'button.bin', await asset('button.bin'));
	await checkProcessor({
		boot: () => targets.start(mcu, image, asset),
		terminals: [...target.terminals.values()],
	});
	const backend = pkg.backend;
	const id = 'test.stm32.instrumented';
	let writes = 0;
	installBackend(device.id, { ...backend, engine: {
		...backend.engine, id,
		async boot(...args) {
			const cpu = await backend.engine.boot(...args);
			const pad = cpu.pad;
			cpu.pad = io => {
				writes++;
				const p = pad(io);
				return { ...p, outputOhms: 120 };
			};
			return cpu;
		},
	} });
	const sim = await setup(t, 'button', {}, new Map([['U1', id]]));
	sim.engine.setContact('SW1', true);
	const ma = advance(sim, 50);
	assert.ok(writes > 0 && ma > 2.8 && ma < 2.9);
	assert.equal(targets.get(device.id).engine, target.engine);
	assert.equal(describeEngine(id).timing, 'functional');
	assert.ok(!describeEngine(id).capabilities.includes('i2c.hardware'));
});

test('接口版本、缺资源、错误端子、重复 ID 均不能留下半注册状态', async () => {
	const id = 'test.stm32.partial';
	const draft = {
		device: { ...device, id, driver: id },
		target: { ...target, engine: id },
		backend: { ...pkg.backend, engine: { ...pkg.backend.engine, id } },
	};
	assert.throws(() => installProcessor(pkg), /重复/);
	assert.throws(() => installProcessor({ ...draft, backend: { ...draft.backend, api: 2 } }), /版本/);
	assert.throws(() => installProcessor({ ...draft, target: { ...draft.target, terminals: new Map([['INVALID', 1]]) } }), /引脚/);
	assert.throws(() => installProcessor({ ...draft, target: { ...draft.target, ground: [24] } }), /引脚/);
	assert.throws(() => targets.get(id), /未安装/);
	assert.throws(() => processors.get(id, target.id), /未安装/);
	assert.equal(describeEngine(id), undefined);
	installBackend(device.id, { ...draft.backend, assets: [] });
	await assert.rejects(start('button', {}, new Map([['U1', id]])), /未声明/);
});

test('不支持的片上外设写入立即停止，禁止跳过，释放后不可运行', async () => {
	const { mcu } = schematic('button');
	const file = await asset('unsupported.bin');
	const cpu = await targets.start(mcu, targets.bind(mcu, 'other.bin', file), asset);
	try { assert.throws(() => cpu.run(100), /PC=.+0x40005400/); }
	finally { cpu.free(); }
	assert.throws(() => cpu.run(200), /释放/);
});

test('SDA 串联 0 Ω 与开关，断开 → 接通 → 断开 → 恢复', async t => {
	const sim = await setup(t, 'thermal', { series: true });
	sim.sensor.model.set('temperature', 30);
	for (const on of [false, true, false, true]) {
		sim.engine.setContact('SW2', on);
		const ma = advance(sim, 35000);
		assert.ok(on ? ma > 3.5 : ma === 0);
		if (!on) {
			const reads = sim.sensor.reads;
			advance(sim, 20000);
			assert.equal(sim.sensor.reads, reads);
		}
	}
});

test('同一固件与 10 kΩ 上拉，SDA 过大电容使温控读取失败', async t => {
	for (const cap of ['100pF', '100nF']) {
		const sim = await setup(t, 'thermal', { cap });
		sim.sensor.model.set('temperature', 30);
		const ma = advance(sim, 25000);
		t.diagnostic(JSON.stringify({ cap, ma, reads: sim.sensor.reads }));
		if (cap === '100pF') {
			assert.ok(sim.sensor.reads >= 1 && ma > 3.5);
		}
		else {
			assert.equal(sim.sensor.reads, 0);
			assert.equal(ma, 0);
		}
	}
});
