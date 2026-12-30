import { frame, hexByte, word } from './result.mjs';

export const i2c = {
	id: 'i2c',
	label: 'I²C · 7 位',
	channels: [{ key: 'x', label: 'SDA' }, { key: 'y', label: 'SCL' }],
	statusLabel: '应答 · 含地址',
	note: 'A 表示应答，读末尾的 N 表示主控结束读取。',
	decode: decodeI2c,
};

function decodeI2c(rows, end, { x, y }, level) {
	const result = [];
	let prev = rows[0], partial = null, bits = 0, byte = 0, start = 0;
	for (const row of rows) {
		const t = row[0], oldD = level(prev, x), oldC = level(prev, y), d = level(row, x), c = level(row, y);
		if (t > end) break;
		prev = row;
		if ([d, c, oldD, oldC].includes(null)) {
			partial = null;
			bits = byte = 0;
			continue;
		}
		// I²C starts and stops are SDA transitions while SCL stays high.
		if (oldC === 1 && c === 1 && oldD !== d) {
			partial = d ? null : frame(t, t, '', '', '', []);
			bits = byte = 0;
			continue;
		}
		if (!partial || oldC !== 0 || c !== 1) continue;
		if (!bits) start = t;
		if (++bits <= 8) {
			byte = (byte << 1) | d;
			continue;
		}
		const period = (t - start) / 8;
		const address = !partial.words.length;
		const value = hexByte(byte);
		if (address) {
			partial.read = !!(byte & 1);
			partial.label = '0x' + hexByte(byte >> 1) + (partial.read ? ' 读' : ' 写') + (d ? ' NACK' : ' ACK');
			result.push(partial);
		}
		else partial.data += (partial.data ? ' ' : '') + value;
		partial.check += (partial.check ? ' ' : '') + (d ? 'N' : 'A');
		partial.words.push(word(start - period / 2, Math.min(t + period / 2, end), (address ? '0x' : '') + value + (d ? ' N' : ' A'), !d));
		partial.b = Math.min(t + period / 2, end);
		bits = byte = 0;
	}
	return result;
}
