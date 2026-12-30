// Read a logic-side signal or a differential pair. Unknown levels invalidate a symbol.
export function signalReader({ x, y }, level, difference) {
	if (!y) return row => level(row, x);
	return row => Number.isFinite(row[x]) && Number.isFinite(row[y]) ? difference(row[x] - row[y]) : null;
}

// Input is a sparse, piecewise-constant voltage trace. Time always advances.
export function sampler(rows, read, position = 0) {
	return time => {
		while (position + 1 < rows.length && rows[position + 1][0] <= time) position++;
		return read(rows[position]);
	};
}

export function* characters(rows, end, read, baud, format) {
	if (!Number.isFinite(baud) || baud <= 0) return;
	const period = 1e12 / baud;
	const parity = format[1], stops = Number(format[2]);
	const size = 9 + Number(parity !== 'N') + stops;
	const bit = sampler(rows, read);
	let previous = read(rows[0]), ready = -Infinity;
	for (const row of rows) {
		const t = row[0], data = read(row);
		const falling = previous === 1 && data === 0;
		previous = data;
		if (!falling || t < ready) continue;
		if (t + (size - 0.5) * period > end) break;
		if (bit(t + 0.5 * period) !== 0) continue;
		let value = 0, xor = 0, valid = true;
		for (let i = 0; i < 8; i++) {
			const n = bit(t + (1.5 + i) * period);
			if (n === null) valid = false;
			else {
				value |= n << i;
				xor ^= n;
			}
		}
		const p = parity === 'N' ? 0 : bit(t + 9.5 * period);
		const parityOk = parity === 'N' || (xor ^ p) === Number(parity === 'O');
		let stop = true;
		for (let i = size - stops; i < size; i++) {
			const n = bit(t + (i + 0.5) * period);
			if (n === null) valid = false;
			if (n !== 1) stop = false;
		}
		ready = t + (size - 0.5) * period;
		yield { a: t, b: Math.min(end, t + size * period), value, valid: valid && p !== null, parityOk, stop };
	}
}
