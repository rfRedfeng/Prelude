import test from 'node:test';
import assert from 'node:assert/strict';
import { decode } from '../../core/measurement/decode.mjs';

const options = { x: 1, threshold: 1.65 };
const bits = (value, width = 8) => value.toString(2).padStart(width, '0');
const levels = (chars, baud, voltage) => Array.from(chars, (bit, i) => [i * 1e12 / baud, ...voltage(+bit)]);
const logic = bit => [3.3 * bit];

test('经典 CAN 扩展帧、远程请求、差分、无应答、CRC 和截断', () => {
	const extended = '0000011101010111110100110111101111000001100000100001111101110000111011110001011111111';
	const remote = '010110100101100100010111110110111011011111111';
	function read(frame, pair = false) {
		const rows = levels('11111111111' + frame, 500000, pair ? b => [3.5 - b, 1.5 + b] : logic);
		return decode(rows, rows.length * 2e6, { protocol: 'can', ...options, y: pair ? 2 : 0 });
	}
	for (const pair of [true, false]) {
		const [f] = read(extended, pair);
		assert.match(f.label, /扩展 0x01ABCDEF/);
		assert.equal(f.data, '00 FF');
		assert.equal(f.check, 'CRC 通过 · ACK');
		assert.match(read(remote, pair)[0].label, /0x5A5 远程 · DLC 8/);
	}
	assert.deepEqual(read(extended.slice(0, -5)), []);
	assert.match(read(extended.slice(0, -9) + '1'.repeat(9))[0].check, /无 ACK/);
	const corrupt = extended.slice(0, -12) + (1 - Number(extended.at(-12))) + extended.slice(-11);
	assert.match(read(corrupt)[0].check, /CRC 错误/);
});

test('RS-485 两路差分和逻辑侧、RTU 分帧、奇偶校验和错误 CRC', () => {
	const bytes = [1, 3, 0, 0, 0, 10, 197, 205];
	const rtu = values => values.map(n => {
		const data = [...bits(n)].reverse().join('');
		return '0' + data + ([...data].filter(b => b === '1').length % 2) + '1';
	}).join('');
	const packet = rtu(bytes);
	for (const pair of [false, true]) {
		const bad = packet.slice(0, 9) + '0' + packet.slice(10);
		const rows = levels('1'.repeat(45) + [packet, bad, rtu([...bytes.slice(0, 7), 206])].join('1'.repeat(42)), 9600, pair ? b => [b * 3.3, (1 - b) * 3.3] : logic);
		const config = { protocol: 'rs485', ...options, format: '8E1', y: pair ? 2 : 0 };
		const frames = decode(rows, rows.length * 1e12 / 9600, config);
		assert.equal(frames.length, 3);
		assert.equal(frames[0].data, '01 03 00 00 00 0A C5 CD');
		assert.equal(frames[0].check, 'CRC 通过');
		assert.match(frames[1].check, /奇偶校验错误/);
		assert.match(frames[2].check, /CRC 错误/);
		assert.deepEqual(decode(rows, rows[65][0], config), []);
	}
});

test('I²S 从半个时隙开始，按 WS 翻转一拍后对齐，断线时丢弃不完整字', () => {
	const rows = [];
	const push = (sd, clk, ws) => rows.push([rows.length * 500, 3 * sd, 3 * clk, 3 * ws]);
	for (const [data, ws] of [['101', 1], ['0' + bits(0x89abcdef, 32), 0], ['0' + bits(0xf1234567, 32), 1]]) {
		for (const b of data) {
			push(+b, 0, ws);
			push(+b, 1, ws);
		}
	}
	const read = () => decode(rows, rows.at(-1)[0], { ...options, protocol: 'i2s', y: 2, ws: 3, bits: 32 });
	assert.deepEqual(read().map(f => f.data), ['89ABCDEF', 'F1234567']);
	rows.at(-1)[1] = null;
	assert.deepEqual(read().map(f => f.data), ['89ABCDEF']);
});

test('I3C SDR 动态地址分配、错误 T 位与未完成写入', () => {
	const rows = [];
	const push = (sda, scl) => rows.push([rows.length * 500, sda * 3, scl * 3]);
	function message(sequence) {
		push(1, 1); push(0, 1);
		for (const bit of sequence) {
			push(+bit, 0); push(+bit, 1);
		}
		push(1, 0);
	}
	message(bits(0xfc) + '0' + bits(7) + '0');
	message(bits(0xfd) + '0' + bits(0, 64) + bits(0x54) + '0');
	push(0, 0); push(0, 1); push(1, 1);
	const config = { ...options, protocol: 'i3c', y: 2 };
	const read = () => decode(rows, rows.at(-1)[0], config);
	assert.match(read()[0].label, /CCC · ENTDAA/);
	assert.match(read()[1].label, /ENTDAA · 0x2A/);
	assert.match(read()[1].check, /奇校验通过 · 地址 ACK/);
	rows.length = 0;
	message(bits(0x54) + '0' + bits(0) + '0');
	assert.deepEqual(read(), []);
	push(0, 0); push(0, 1); push(1, 1);
	assert.match(read()[0].check, /奇校验错误/);
});
