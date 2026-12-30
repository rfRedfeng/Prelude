import { frame, hexByte, word } from './result.mjs';

export const spi = {
	id: 'spi',
	label: 'SPI · 8 位',
	channels: [{ key: 'x', label: 'DATA' }, { key: 'y', label: 'SCK' }, { key: 'cs', label: 'CS 低有效', optional: true }],
	settings: [{ key: 'mode', label: '模式', initial: 0, values: [0, 1, 2, 3] }],
	note: '每 8 位一组，高位先行。未接 CS 时从首个采样沿分组。',
	decode: decodeSpi,
};

function decodeSpi(rows, end, { x, y, cs, mode }, level) {
	const result = [];
	let prev = rows[0], bits = 0, byte = 0, start = 0;
	for (const row of rows) {
		const t = row[0], oldD = level(prev, x), oldC = level(prev, y), d = level(row, x), c = level(row, y);
		if (t > end) break;
		const selected = !cs || (level(prev, cs) === 0 && level(row, cs) === 0);
		prev = row;
		if ([d, c, oldD, oldC].includes(null) || !selected) {
			bits = byte = 0;
			continue;
		}
		const rising = mode === 0 || mode === 3;
		if (oldC === c || c !== Number(rising)) continue;
		if (bits === 0) start = t;
		byte = (byte << 1) | d;
		if (++bits === 8) {
			const value = hexByte(byte);
			result.push(frame(start, t, 'SPI · 模式 ' + mode, value, cs ? 'CS 有效' : '无片选边界', [word(start, t, value, true)]));
			bits = byte = 0;
		}
	}
	return result;
}
