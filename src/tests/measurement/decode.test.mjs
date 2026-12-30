import assert from 'node:assert/strict';
import test from 'node:test';
import { Capture } from '../../core/measurement/capture.ts';
import { decode } from '../../core/measurement/decode.mjs';
import { Recorder } from '../../core/measurement/recorder.ts';

const i2c = { protocol: 'i2c', threshold: 1.65, x: 1, y: 2 };
const clips = [
	{ channel: 'GND', net: 'ref', label: 'G' },
	{ channel: 'D0', net: 'a', label: 'SDA' },
	{ channel: 'D1', net: 'b', label: 'SCL' },
];

function transaction(words) {
	const rows = [];
	const push = (a, b) => rows.push([rows.length * 1000000, a * 3.3, b * 3.3]);
	push(1, 1);
	push(0, 1);
	for (const [byte, ack] of words) {
		for (let bit = 7; bit >= -1; bit--) {
			const data = bit === -1 ? Number(!ack) : (byte >> bit) & 1;
			push(data, 0);
			push(data, 1);
		}
	}
	push(0, 0);
	push(0, 1);
	push(1, 1);
	return rows;
}

test('只读同一组电压样本恢复 I²C 地址、写入和应答，数字边沿独立复核', () => {
	const rows = transaction([[0xa4, true], [0xa5, true], [0x19, true]]);
	const recorder = new Recorder();
	const capture = new Capture({ SDA: 3, SCL: 4 }, 1024, 8);
	recorder.begin(clips);
	recorder.request(1);
	for (const [ps, data, clk] of rows) {
		const nodes = new Map([['ref', 0.25], ['a', data + 0.25], ['b', clk + 0.25]]);
		const before = new Map(nodes);
		recorder.observe(ps, nodes);
		capture.sample(ps * 8 / 1e6, !!data, !!clk);
		assert.deepEqual(nodes, before);
	}
	recorder.advance(1e9);
	const seg = recorder.status().segment;
	assert.ok(seg.done && !seg.full);
	const saved = recorder.chunk(seg.id, 0).rows;
	const frames = decode(Object.freeze(saved.map(row => Object.freeze(row))), seg.end, i2c);
	assert.deepEqual(frames.map(f => [f.label, f.data, f.check]), [['0x52 写 ACK', 'A5 19', 'A A A']]);
	assert.deepEqual(capture.frames.map(f => [f.address, f.writeHex, f.acks]), [[0x52, 'a5 19', [true, true, true]]]);
	assert.equal(decode(saved, seg.end, { ...i2c, threshold: 3.4 }).length, 0);
	assert.deepEqual(recorder.chunk(seg.id, 0).rows, saved);
});

test('错址、采样截断和悬空不产生有效字节', () => {
	const nack = transaction([[0x88, false]]);
	const frames = decode(nack, nack.at(-1)[0], i2c);
	assert.deepEqual(frames.map(f => [f.label, f.data, f.check]), [['0x44 写 NACK', '', 'N']]);
	const rows = transaction([[0x89, true], [0x2c, false]]);
	const end = rows.at(-1)[0];
	assert.equal(decode(rows, rows[12][0], i2c).length, 0);
	assert.equal(decode(rows, end, i2c)[0].data, '2C');
	rows[9][1] = null;
	assert.equal(decode(rows, end, i2c).length, 0);
});

test('UART 从起始沿在位中心采样，缺电平、停止位错误和不完整帧有别', () => {
	const uart = { protocol: 'uart', x: 1, baud: 100000, threshold: 1.65 };
	const rows = [1, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1].map((bit, index) => [index * 1e7, bit * 3.3]);
	const end = 11e7;
	assert.equal(decode(rows, end, uart)[0].data, '2D');
	assert.equal(decode(rows, end - 1e7, uart).length, 0);
	rows.at(-1)[1] = 0;
	assert.equal(decode(rows, end, uart)[0].check, '帧错误');
	rows[2][1] = null;
	assert.equal(decode(rows, end, uart).length, 0);
});

test('读回快照与原始行隔离，悬空、零伏和停止时刻分别保留', () => {
	const recorder = new Recorder();
	const input = structuredClone(clips);
	recorder.begin(input);
	input[1].net = 'b';
	recorder.request(1);
	recorder.observe(42, new Map([['ref', 0], ['a', 0], ['b', 0]]), new Set(['b']));
	recorder.stop();
	const { segment, recent } = recorder.status();
	assert.equal(segment.end, 42);
	assert.equal(segment.channels[0].net, 'a');
	segment.channels[0].net = 'changed';
	recent[0][1] = 3;
	recorder.chunk(segment.id, 0).rows[0][2] = 2;
	assert.deepEqual(recorder.chunk(segment.id, 0).rows, [[42, 0, null, null, null]]);
	assert.equal(recorder.status().segment.channels[0].net, 'a');
});

const dht11 = { protocol: 'dht11', x: 3, threshold: 1.65 };
const ps = us => us * 1e6;

function singleWire(bytes, start = 0) {
	let now = start;
	const rows = [];
	function pulse(value, duration) {
		rows.push([ps(now), null, 0, value * 3.3, null]);
		// Edges or voltage adjustments on other probes are not DATA edges.
		rows.push([ps(now + duration / 2), null, 3.3, value ? 3.2 : 0.07, null]);
		now += duration;
	}
	pulse(1, 100);
	pulse(0, 20000);
	pulse(1, 30);
	pulse(0, 80);
	pulse(1, 80);
	for (const byte of bytes) {
		for (let bit = 7; bit >= 0; bit--) {
			pulse(0, 50);
			pulse(1, (byte >> bit) & 1 ? 70 : 27);
		}
	}
	pulse(0, 50);
	pulse(1, 100);
	return rows;
}

test('DHT11 单通道解码五个原始字节并保留每个字节的波形区间', () => {
	const rows = singleWire([0x37, 0x01, 0x19, 0x02, 0x53]);
	const [frame] = decode(rows, rows.at(-1)[0], dht11);
	assert.equal(frame.label, 'DHT11 · 40 位');
	assert.equal(frame.data, '37 01 19 02 53');
	assert.equal(frame.check, '校验通过');
	assert.equal(frame.a, ps(100));
	assert.equal(frame.b, rows.at(-4)[0]);
	assert.deepEqual(frame.words.map(word => word.value), frame.data.split(' '));
	for (const [i, word] of frame.words.entries()) {
		assert.ok(frame.a < word.a && word.a < word.b && word.b <= frame.b);
		assert.ok(i === 0 || frame.words[i - 1].b === word.a);
	}
});

test('DHT11 保留出错的帧并校验低八位，之后仍可读下一帧', () => {
	const bad = singleWire([0xa5, 0xa5, 0x01, 0x02, 0xff]);
	const good = singleWire([0xa5, 0xa5, 0x01, 0x02, 0x4d], 50000);
	const frames = decode([...bad, ...good], good.at(-1)[0], dht11);
	assert.deepEqual(frames.map(f => [f.data, f.check, f.words.at(-1).ack]), [
		['A5 A5 01 02 FF', '校验错误 · 应为 4D', false],
		['A5 A5 01 02 4D', '校验通过', true],
	]);
});

test('DHT11 忽略采集截断、悬空和位宽超出判定范围的片段', () => {
	const rows = singleWire([0, 0, 0, 0, 0]);
	const end = rows.at(-1)[0];
	assert.equal(decode(rows.slice(2), end, dht11).length, 0);
	assert.equal(decode(rows, rows.at(-5)[0], dht11).length, 0);
	assert.equal(decode(rows, end, { ...dht11, x: 1 }).length, 0);
	const floating = rows.map((row, i) => i === 23 ? [row[0], null, 0, null] : row);
	assert.equal(decode(floating, end, dht11).length, 0);
	const missingEndEdge = rows.map((row, i) => i >= rows.length - 4 ? [row[0], null, 0, null] : row);
	assert.equal(decode(missingEndEdge, end, dht11).length, 0);
	const malformed = structuredClone(rows);
	for (let i = 14; i < malformed.length; i++) malformed[i][0] += ps(20);
	assert.equal(decode(malformed, end + ps(20), dht11).length, 0);
});
