// The analyzer embeds this self-contained function in its isolated window.
// Input rows are [time_ps, D0_V, D1_V, D2_V, D3_V]. null means unobserved.
export function decode(rows, end, opts) {
	const { protocol, threshold, x, y, cs, baud, mode } = opts;
	const level = (row, index) => Number.isFinite(row[index]) ? Number(row[index] >= threshold) : null;
	const result = [];
	const hexByte = b => b.toString(16).padStart(2, '0').toUpperCase();
	if (!['uart', 'spi', 'i2c'].includes(protocol) || !rows.length || !Number.isFinite(end) || !Number.isFinite(threshold)) return result;
	let prev = rows[0], partial = null, bits = 0, byte = 0, start = 0;
	const word = (a, b, value, ack) => ({ a, b, value, ack });
	const frame = (a, b, label, data, check, words) => ({ a, b, label, data, check, words });
	if (protocol === 'uart') {
		if (!Number.isFinite(baud) || baud <= 0) return result;
		const period = 1e12 / baud;
		let ready = -1, position = 0;
		function bit(time) {
			while (position + 1 < rows.length && rows[position + 1][0] <= time) position++;
			return level(rows[position], x);
		}
		for (const row of rows) {
			const t = row[0], edge = level(prev, x) === 1 && level(row, x) === 0;
			prev = row;
			if (!edge || t < ready) continue;
			if (t + 9.5 * period > end) break;
			if (bit(t + 0.5 * period) !== 0) continue;
			let valid = true, value = 0;
			for (let i = 0; i < 8; i++) {
				const n = bit(t + (1.5 + i) * period);
				if (n === null) valid = false;
				else value |= n << i;
			}
			const stop = bit(t + 9.5 * period);
			ready = t + 9.5 * period;
			if (!valid || stop === null) continue;
			const b = Math.min(end, t + period * 10);
			result.push(frame(t, b, 'UART · 8N1', hexByte(value), stop ? '停止位正常' : '帧错误',
				[word(t + period, t + 9 * period, hexByte(value), !!stop)]));
		}
		return result;
	}
	for (const row of rows) {
		const t = row[0], oldD = level(prev, x), oldC = level(prev, y), d = level(row, x), c = level(row, y);
		if (t > end) break;
		const selected = !cs || protocol !== 'spi' || (level(prev, cs) === 0 && level(row, cs) === 0);
		prev = row;
		if ([d, c, oldD, oldC].includes(null) || !selected) {
			partial = null;
			bits = byte = 0;
			continue;
		}
		if (protocol === 'spi') {
			const rising = mode === 0 || mode === 3;
			if (oldC === c || c !== Number(rising)) continue;
			if (bits === 0) start = t;
			byte = (byte << 1) | d;
			if (++bits === 8) {
				const value = hexByte(byte);
				result.push(frame(start, t, 'SPI · 模式 ' + mode, value, cs ? 'CS 有效' : '无片选边界', [word(start, t, value, true)]));
				bits = byte = 0;
			}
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
