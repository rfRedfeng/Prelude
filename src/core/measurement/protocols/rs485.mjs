import { frame, hexByte, word } from './result.mjs';
import { characters, signalReader } from './serial.mjs';

export const rs485 = {
	id: 'rs485',
	label: 'RS-485 · Modbus RTU',
	channels: [{ key: 'x', label: 'RX / D+' }, { key: 'y', label: 'D−', optional: true }],
	settings: [
		{ key: 'baud', label: '波特率', initial: 9600, min: 50, max: 10000000 },
		{ key: 'format', label: '格式', initial: '8N1', values: ['8N1', '8E1', '8O1', '8N2'] },
	],
	note: '单路接 RX，差分接 D+、D−。按 Modbus RTU 静默间隔分帧，末两字节为 CRC（低字节在前）。',
	decode: decodeRtu,
};

function crc16(bytes) {
	let crc = 0xffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
	}
	return crc;
}

function decodeRtu(rows, end, options, level) {
	const { baud = 9600, format = '8N1' } = options;
	if (!rs485.settings[1].values.includes(format) || !Number.isFinite(baud) || baud <= 0) return [];
	const read = signalReader(options, level, v => Math.abs(v) < 0.2 ? null : Number(v > 0));
	const charTime = (format === '8N1' ? 10 : 11) * 1e12 / baud;
	const gap = baud > 19200 ? 1750e6 : charTime * 3.5;
	const timeout = baud > 19200 ? 750e6 : charTime * 1.5;
	const frames = [];
	let packet = [], interrupted = false;
	function finish() {
		if (packet.length < 4 || packet.length > 256 || packet.some(c => !c.valid)) return;
		const bytes = packet.map(c => c.value);
		const crcOk = crc16(bytes) === 0;
		const words = packet.map((c, index) => word(c.a, c.b, hexByte(c.value),
			c.stop && c.parityOk && (index < bytes.length - 2 || crcOk)));
		const checks = [];
		if (interrupted) checks.push('帧内超时');
		if (packet.some(c => !c.stop)) checks.push('停止位错误');
		if (packet.some(c => !c.parityOk)) checks.push('奇偶校验错误');
		checks.push(crcOk ? 'CRC 通过' : 'CRC 错误');
		const label = 'RTU · 站 ' + bytes[0] + ' · 功能 ' + hexByte(bytes[1]);
		frames.push(frame(packet[0].a, packet.at(-1).b, label, bytes.map(hexByte).join(' '), checks.join(' · '), words));
	}
	for (const c of characters(rows, end, read, baud, format)) {
		const idle = packet.length ? c.a - packet.at(-1).b : 0;
		if (idle >= gap) {
			finish();
			packet = [];
			interrupted = false;
		}
		else if (idle > timeout) interrupted = true;
		packet.push(c);
	}
	finish();
	return frames;
}
