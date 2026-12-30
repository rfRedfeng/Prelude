import { frame, hexByte, word } from './result.mjs';

export const i3c = {
	id: 'i3c',
	label: 'I3C · Basic SDR',
	channels: [{ key: 'x', label: 'SDA' }, { key: 'y', label: 'SCL' }],
	note: '写入核对奇校验，读取显示 T 位。首地址读请求可能为 IBI，需结合发起方确认。',
	decode: decodeI3c,
};

function number(bits, start, length) {
	let value = 0;
	for (let i = start; i < start + length; i++) value = value * 2 + bits[i].value;
	return value;
}

function odd(value) {
	let parity = 0;
	while (value) {
		parity ^= value & 1;
		value >>>= 1;
	}
	return parity === 1;
}

function segment(a, b, bits, repeated, assigning) {
	if (bits.length < 9) return;
	const address = number(bits, 0, 7), read = bits[7].value, ack = !bits[8].value;
	const hex = '0x' + hexByte(address);
	let label = hex + (read ? ' 读' : ' 写');
	const words = [word(a, bits[8].time, label, ack)];
	const checks = [ack ? 'ACK' : 'NACK'];
	const bytes = [];
	let nextAssignment = false;
	if (assigning && address === 0x7e && read && ack) {
		// ENTDAA arbitration has 64 consecutive bits without byte T-bits,
		// then a seven-bit address, odd parity, and a target ACK.
		if (bits.length < 82 || bits.length > 83) return;
		for (let i = 9; i < 73; i += 8) {
			const value = hexByte(number(bits, i, 8));
			bytes.push(value);
			words.push(word(bits[i].time, bits[i + 7].time, value, true));
		}
		const assigned = number(bits, 73, 8);
		const ok = odd(assigned), accepted = !bits[81].value;
		const target = '0x' + hexByte(assigned >> 1);
		label = 'ENTDAA · ' + target;
		bytes.push(hexByte(assigned));
		words.push(word(bits[73].time, bits[81].time, target, ok && accepted));
		checks.push(ok ? '奇校验通过' : '奇校验错误', accepted ? '地址 ACK' : '地址 NACK');
		nextAssignment = ok && accepted;
	}
	else {
		// A clock edge preparing STOP or repeated START is not a payload bit.
		if (bits.length % 9 > 1 || (!ack && bits.length > 10)) return;
		if (read && !repeated && address !== 0x7e) label += ' / IBI 候选';
		let parityOk = true;
		for (let i = 9; i + 8 < bits.length; i += 9) {
			const byte = number(bits, i, 8), t = bits[i + 8].value;
			const valid = read ? t === 1 || i + 17 >= bits.length : odd(byte * 2 + t);
			if (!valid && read) return;
			if (!valid) parityOk = false;
			bytes.push(hexByte(byte));
			words.push(word(bits[i].time, bits[i + 8].time, hexByte(byte) + ' T' + t, valid));
		}
		if (bytes.length && read) checks.push(bits[bytes.length * 9 + 8].value ? 'T1 · 控制器结束' : 'T0 · 目标结束');
		if (bytes.length && !read) checks.push(parityOk ? '奇校验通过' : '奇校验错误');
		if (address === 0x7e && !read && bytes.length) {
			const code = bytes[0];
			nextAssignment = code === '07' && parityOk && bytes.length === 1;
			label = nextAssignment ? 'CCC · ENTDAA' : 'CCC · 0x' + code;
		}
	}
	return { result: frame(a, b, label, bytes.join(' '), checks.join(' · '), words), nextAssignment };
}

function decodeI3c(rows, end, { x, y }, level) {
	const frames = [];
	let oldData = null, oldClock = null, start = null, bits = [];
	let repeated = false, assigning = false;
	for (const row of rows) {
		const time = row[0], data = level(row, x), clock = level(row, y);
		if (time > end) break;
		if (data === null || clock === null) {
			start = null;
			assigning = false;
		}
		else if (clock === 1 && oldClock === 1 && oldData !== null && data !== oldData) {
			const active = start !== null;
			const decoded = active && segment(start, time, bits, repeated, assigning);
			if (decoded) frames.push(decoded.result);
			repeated = active && data === 0;
			assigning = repeated && !!decoded?.nextAssignment;
			start = data === 0 ? time : null;
			bits = [];
		}
		else if (start !== null && oldClock === 0 && clock === 1) {
			bits.push({ time, value: data });
		}
		oldClock = clock;
		oldData = data;
	}
	return frames;
}
