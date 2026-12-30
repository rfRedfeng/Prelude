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
