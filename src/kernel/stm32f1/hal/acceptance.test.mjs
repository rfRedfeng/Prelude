import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { decode } from '../../../core/measurement/decode.mjs';
import { Recorder } from '../../../core/measurement/recorder.ts';
import { advance, startWith } from '../fixture.mjs';
import { installF103 } from './index.ts';

installF103();
const path = new URL('../../../lab/stm32-f1/hal/', import.meta.url);
const asset = async file => new Uint8Array(await readFile(new URL(file, path)));

async function setup(t, options = {}, name = 'hal') {
	const sim = await startWith(asset, name, options);
	t.after(() => { sim.engine.stop(); sim.cpu.free(); });
	sim.sensor.model.set('temperature', 30);
	return sim;
}

for (const remap of [false, true]) {
	test('Cube HAL IT · ' + (remap ? 'PB8/9 重映射' : 'PB6/7 默认') + ' · 独立探头、寄存器和支路电流', async t => {
		const sim = await setup(t, { remap }, remap ? 'hal-remap' : 'hal');
		const { pins, entries } = sim.cpu;
		const recorder = sim.recorder = new Recorder();
		recorder.begin([{ channel: 'GND', net: 'GND' }, { channel: 'D0', net: 'SDA' }, { channel: 'D1', net: 'SCL' }]);
		recorder.request(25);
		assert.ok(advance(sim, 16000) > 3.5);
		// Between transactions the pull-ups raise both pads even though ODR is zero.
		assert.equal(pins.read(1, 12), 0);
		for (const io of [pins.scl, pins.sda]) {
			assert.equal(pins.level(io), true);
			assert.equal(sim.state.ports.get(io).drive, null);
			assert.ok(sim.state.ports.get(io).volts > 3.29);
		}
		assert.ok(advance(sim, 9000) > 3.5);
		assert.equal(pins.mapr & 2, remap ? 2 : 0);
		const config = pins.read(1, remap ? 4 : 0); // B CRH / CRL
		assert.equal((config >>> (remap ? 0 : 24)) & 255, 255);
		assert.equal(pins.read(0, 12) & 32, 32); // PA5 ODR
		assert.equal(pins.read(0, 8) & 32, 32); // PA5 IDR
		assert.ok(entries.get(31) >= 10 && entries.get(-1) >= 20);
		assert.equal(entries.get(32), undefined);
		const segment = recorder.status().segment;
		assert.ok(segment.done && !segment.full);
		const rows = [];
		for (let i = 0; rows.length < segment.count; i++) rows.push(...recorder.chunk(segment.id, i).rows);
		const frames = decode(rows, segment.end, { protocol: 'i2c', x: 1, y: 2, threshold: 1.65 });
		assert.deepEqual(frames.slice(0, 2).map(f => [f.label, f.data, f.check]), [
			['0x44 写 ACK', '2C 06', 'A A A'],
			['0x44 读 ACK', '6D B6 8D 73 33 01', 'A A A A A A N'],
		]);
		let low, longest = 0;
		for (const [ps,, scl] of rows) {
			if (scl < 1.65) low ??= ps;
			else if (low !== undefined) { longest = Math.max(longest, ps - low); low = undefined; }
		}
		assert.ok(longest > 12e9);
		// The master releases SCL during stretch. The peer sinks the line.
		assert.equal(sim.state.ports.get(pins.scl).drive, null);
		assert.ok(sim.state.ports.get(pins.scl).volts < 0.05);
		assert.equal(pins.level(pins.scl), false);
		// The first response bit of 0x6D is zero, already driven while SCL is held.
		assert.equal(pins.level(pins.sda), false);
		assert.equal(sim.state.ports.get(pins.sda).drive, null);
		assert.equal(sim.state.ports.get(pins.scl).ma, 0);
		const sink = sim.engine.measurements().find(m => m.path === 'SCL → VSS');
		assert.ok(sink.ma > 0.32 && sink.ma < 0.34);
		t.diagnostic(JSON.stringify({ remap, longestLowMs: longest / 1e9, sinkMa: sink.ma, irq: [...entries] }));
		for (const [temp, lit] of [[29, true], [28, false], [29, false], [30, true]]) {
			sim.sensor.model.set('temperature', temp);
			const before = sim.sensor.reads;
			const ma = advance(sim, 45000);
			assert.ok(sim.sensor.reads >= before + 2);
			assert.ok(lit ? ma > 3.5 : ma === 0);
		}
	});
}

for (const [label, options] of [['断 SDA', { sda: 'OPEN' }], ['错地址', { addr: '3V3' }], ['反接', { scl: 'SDA', sda: 'SCL' }]]) {
	test(label + ' · 硬件 AF 进入 I²C1_ER 且无读数', async t => {
		const sim = await setup(t, options);
		assert.equal(advance(sim, 25000), 0);
		assert.equal(sim.sensor.reads, 0);
		assert.ok(sim.cpu.entries.get(32) >= 1);
	});
}

test('固件改为 PB8/9 而图纸仍为 PB6/7，既无读数也不能驱动旧线', async t => {
	const sim = await setup(t, {}, 'hal-remap');
	assert.equal(advance(sim, 50000), 0);
	assert.equal(sim.sensor.reads, 0);
	assert.equal(sim.cpu.pins.mapr & 2, 2);
	for (const io of [22, 23]) assert.equal(sim.state.ports.get(io).drive, null);
});

test('SDA 经过 0 Ω 与开关 · 中断错误后重试和恢复', async t => {
	const sim = await setup(t, { series: true });
	for (const closed of [false, true, false, true]) {
		sim.engine.setContact('SW2', closed);
		const ma = advance(sim, 55000);
		assert.ok(closed ? ma > 3.5 : ma === 0);
	}
	assert.ok(sim.cpu.entries.get(32) && sim.cpu.entries.get(31));
});

test('相同固件和阻值，过大的 SDA 对地电容阻止完整接收', async t => {
	for (const cap of ['100pF', '100nF']) {
		const sim = await setup(t, { cap });
		const ma = advance(sim, 30000);
		assert.ok(cap === '100pF' ? ma > 3.5 && sim.sensor.reads : ma === 0 && !sim.sensor.reads);
	}
});

// Independent device. It knows only its own two terminal IDs, voltage levels
// and the address straps. No access to the CPU, channel objects or bus events.
function receiver(address) {
	const bytes = [];
	let lastClock = true, lastData = true, active = false, selected = false;
	let bit = 0, byte = 0, low = false;
	const port = {
		pad: id => ({ high: false, low: id === 81 && low, pullDown: false, pullUp: false }),
		receive(levels) {
			const data = levels.get(81), clock = levels.get(37);
			const prior = low;
			if (lastClock && clock && lastData !== data) {
				active = !data;
				selected = false;
				bit = byte = 0;
			}
			if (active && !lastClock && clock) {
				bit++;
				if (bit <= 8) byte = byte * 2 + Number(data);
				if (bit === 8) {
					if (!selected) selected = byte === address * 2;
					else bytes.push(byte);
				}
			}
			if (active && lastClock && !clock) {
				low = bit === 8 && selected;
				if (bit === 9) bit = byte = 0;
			}
			lastClock = clock;
			lastData = data;
			return low !== prior;
		},
	};
	return { bytes, device: { uid: 'test-peer', ref: 'RX1', nets: new Map([[81, 'SDA'], [37, 'SCL']]), port } };
}

test('没有温度模型和探头，任意两端子器件只从电平接收 HAL 发往 0x52 的字节并开漏应答', async t => {
	for (const addr of [0x52, 0x53]) {
		const peer = receiver(addr);
		const sim = await startWith(asset, 'hal-wire', {}, undefined, [peer.device]);
		t.after(() => { sim.engine.stop(); sim.cpu.free(); });
		assert.equal(sim.sensor, undefined);
		assert.equal(sim.recorder, undefined);
		const ma = advance(sim, 5000);
		assert.deepEqual(peer.bytes, addr === 0x52 ? [0xa5, 0x19] : []);
		assert.ok(addr === 0x52 ? ma > 3.5 : ma === 0 && sim.cpu.entries.get(32) > 0);
	}
	const { device } = receiver(0x52);
	device.nets.set(37, 'NONEXISTENT');
	await assert.rejects(startWith(asset, 'hal-wire', {}, undefined, [device]), /连接无效/);
});
