import { frame, hexByte, word } from './result.mjs';

export const dht11 = {
	id: 'dht11',
	label: 'DHT11 · 单总线',
	channels: [{ key: 'x', label: 'DATA' }],
	note: '显示 40 位原始数据。第 5 字节为校验和，单击记录可定位波形。',
	decode: decodeDht11,
};

const psPerUs = 1e6;
const bitCount = 40;
const responsePulses = 4; // Host start, turnaround, and the target's low and high response.
const lastBitHigh = responsePulses + 2 * bitCount - 1;

function pulsesOn(rows, end, channel, level) {
	const pulses = [];
	let start = rows[0][0], current = level(rows[0], channel);
	for (const row of rows) {
		const time = row[0];
		if (time > end) break;
		const next = level(row, channel);
		if (next === current) continue;
		pulses.push({ start, end: time, level: current, next, us: (time - start) / psPerUs });
		start = time;
		current = next;
	}
	return pulses;
}

const within = (pulse, level, min, max = Infinity) =>
	pulse.level === level && pulse.us >= min && pulse.us <= max;

function decodeDht11(rows, end, { x }, level) {
	const pulses = pulsesOn(rows, end, x, level);
	const result = [];
	for (let host = 1; host + lastBitHigh < pulses.length; host++) {
		if (pulses[host - 1].level !== 1 || !within(pulses[host], 0, 18000)
			|| !within(pulses[host + 1], 1, 10, 65)
			|| !within(pulses[host + 2], 0, 60, 100) || !within(pulses[host + 3], 1, 60, 100))
			continue;

		let value = 0, byteStart = 0;
		const bytes = [], words = [];
		for (let bit = 0; bit < bitCount; bit++) {
			const index = host + responsePulses + 2 * bit;
			const low = pulses[index], high = pulses[index + 1];
			if (!within(low, 0, 35, 70)) break;
			const zero = within(high, 1, 15, 40), one = within(high, 1, 55, 90);
			if (!zero && !one) break;
			if (bit % 8 === 0) byteStart = low.start;
			value = (value << 1) | Number(one);
			if (bit % 8 !== 7) continue;
			bytes.push(value);
			words.push(word(byteStart, high.end, hexByte(value), true));
			value = 0;
		}
		// The last falling edge completes all 40 bits. A host can hold DATA low after it.
		const last = pulses[host + lastBitHigh];
		if (bytes.length !== 5 || last.next !== 0) continue;

		const expected = (bytes[0] + bytes[1] + bytes[2] + bytes[3]) & 255;
		words[4].ack = bytes[4] === expected;
		const check = words[4].ack ? '校验通过' : '校验错误 · 应为 ' + hexByte(expected);
		result.push(frame(pulses[host].start, last.end, 'DHT11 · 40 位',
			words.map(item => item.value).join(' '), check, words));
		host += lastBitHigh;
	}
	return result;
}
