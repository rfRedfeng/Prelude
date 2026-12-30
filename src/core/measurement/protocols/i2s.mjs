import { frame, word } from './result.mjs';

export const i2s = {
	id: 'i2s',
	label: 'I²S · 标准',
	channels: [{ key: 'x', label: 'SD' }, { key: 'y', label: 'BCLK' }, { key: 'ws', label: 'WS' }],
	settings: [{ key: 'bits', label: '有效位', initial: 16, values: [8, 16, 20, 24, 32] }],
	note: '上升沿采样。WS 翻转后的下一拍为新声道最高位，低为左，高为右。',
	decode: decodeI2s,
};

function decodeI2s(rows, end, { x, y, ws, bits = 16 }, level) {
	const frames = [];
	if (!i2s.settings[0].values.includes(bits)) return frames;
	let clock = level(rows[0], y), side = level(rows[0], ws);
	let count = 0, value = 0, start = 0, synced = false;
	for (const row of rows) {
		const t = row[0];
		if (t > end) break;
		const next = level(row, y), channel = level(row, ws), data = level(row, x);
		const rising = clock === 0 && next === 1;
		clock = next;
		if (next === null || channel === null || data === null) {
			side = null;
			synced = false;
			continue;
		}
		if (!rising) continue;
		// The edge sampling the new WS may still carry the previous slot's LSB.
		if (synced && count < bits) {
			if (count === 0) start = t;
			value = value * 2 + data;
			if (++count === bits) {
				const hex = value.toString(16).toUpperCase().padStart(Math.ceil(bits / 4), '0');
				frames.push(frame(start, t, side ? 'I²S · 右' : 'I²S · 左', hex,
					bits + ' 位', [word(start, t, hex, true)]));
			}
		}
		if (channel !== side) {
			synced = side !== null;
			count = value = 0;
			side = channel;
		}
	}
	return frames;
}
