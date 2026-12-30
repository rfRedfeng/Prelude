import { frame, hexByte, word } from './result.mjs';
import { sampler, signalReader } from './serial.mjs';

export const can = {
	id: 'can',
	label: 'CAN · 经典',
	channels: [{ key: 'x', label: 'RXD / CANH' }, { key: 'y', label: 'CANL', optional: true }],
	settings: [{ key: 'bitrate', label: '位速率', initial: 500000, min: 1000, max: 1000000 }],
	note: '接 RXD 或 CANH、CANL。按设定位速率采样，支持标准帧、扩展帧及远程帧。',
	decode: decodeCan,
};

function crc15(bits) {
	let crc = 0;
	for (const bit of bits) {
		const feedback = (crc >> 14) ^ bit;
		crc = (crc << 1) & 0x7fff;
		if (feedback) crc ^= 0x4599;
	}
	return crc;
}

function readFrame(rows, end, read, index, period) {
	const start = rows[index][0];
	const sample = sampler(rows, read, index);
	const bits = [], times = [];
	let time = start, last = null, run = 0;
	function raw() {
		const center = time + period / 2;
		time += period;
		return center <= end ? sample(center) : null;
	}
	// SOF through the last CRC bit are stuffed as a continuous stream.
	function take(count) {
		let value = 0;
		while (count-- > 0) {
			const bit = raw();
			if (bit === null) return null;
			times.push(time - period);
			bits.push(bit);
			value = 2 * value + bit;
			run = last === bit ? run + 1 : 1;
			last = bit;
			if (run === 5) {
				const stuff = raw();
				if (stuff === null) return null;
				if (stuff === last) stuffingError = true;
				last = stuff;
				run = 1;
			}
		}
		return value;
	}
	let stuffingError = false;
	if (take(1) !== 0) return;
	let id = take(11), remote = take(1);
	const extended = take(1);
	if (id === null || remote === null || extended === null) return;
	if (extended) {
		if (remote !== 1) return; // SRR
		const low = take(18);
		remote = take(1);
		if (low === null || remote === null || take(1) !== 0) return;
		id = id * 262144 + low;
	}
	if (take(1) !== 0) return; // reserved, excludes CAN FD
	const dlc = take(4);
	if (dlc === null) return;
	const words = [];
	const length = remote ? 0 : Math.min(8, dlc);
	for (let i = 0; i < length; i++) {
		const a = time, byte = take(8);
		if (byte === null) return;
		words.push(word(a, time, hexByte(byte), true));
	}
	const expected = crc15(bits);
	const crc = take(15);
	if (crc === null || raw() !== 1) return;
	const ack = raw();
	if (ack === null || raw() !== 1) return;
	for (let i = 0; i < 7; i++) if (raw() !== 1) return;
	const identifier = '0x' + id.toString(16).toUpperCase().padStart(extended ? 8 : 3, '0');
	const label = (extended ? '扩展 ' : '标准 ') + identifier + (remote ? ' 远程' : '') + ' · DLC ' + dlc;
	const checks = [crc === expected ? 'CRC 通过' : 'CRC 错误', ack === 0 ? 'ACK' : '无 ACK'];
	if (stuffingError) checks.unshift('填充错误');
	const data = words.map(item => item.value).join(' ');
	words.unshift(word(times[1], times[extended ? 32 : 12], identifier, !stuffingError));
	return frame(start, Math.min(time, end), label, data, checks.join(' · '), words);
}

function decodeCan(rows, end, options, level) {
	const { bitrate = 500000 } = options;
	if (!Number.isFinite(bitrate) || bitrate <= 0) return [];
	const period = 1e12 / bitrate;
	const read = signalReader(options, level, v => v >= 0.9 ? 0 : v <= 0.5 ? 1 : null);
	const result = [];
	let previous = null, idle = null, ready = -Infinity;
	for (const [i, row] of rows.entries()) {
		const t = row[0];
		if (t > end) break;
		const bit = read(row);
		if (bit === previous) continue;
		if (bit === 1) idle = t;
		// After a lost frame, wait for a recessive delimiter before trying again.
		if (bit === 0 && previous === 1 && t >= ready && (idle === rows[0][0] || t - idle >= 7 * period)) {
			const decoded = readFrame(rows, end, read, i, period);
			if (decoded) {
				result.push(decoded);
				ready = decoded.b;
			}
		}
		previous = bit;
	}
	return result;
}
