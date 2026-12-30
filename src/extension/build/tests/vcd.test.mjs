import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { checkWord } from './sht31-check.mjs';

// Independent check for the C3 + SHT31 acceptance circuit only. The
// exported VCD has two scalar wires and no protocol or UART metadata.
function replay(text) {
	assert.match(text, /\$timescale 1ps \$end/);
	// The test setup fixes D0 and D1 to the two signal pads. No pin or
	// protocol discovery is performed by the instrument. Accept legacy files.
	assert.match(text, /! (?:D0|SDA_GPIO5) /);
	assert.match(text, /" (?:D1|SCL_GPIO6) /);
	const states = new Map();
	let time = 0;
	let state = 'xx';
	for (const row of text.split(/\r?\n/)) {
		if (row.startsWith('#')) {
			assert.ok(Number(row.slice(1)) >= time);
			time = Number(row.slice(1));
		}
		else if (/^[01][!"]$/.test(row)) {
			state = row[1] === '!' ? row[0] + state.slice(1) : state[0] + row[0];
			// Apply the two simultaneous levels as one transition.
			states.set(time, state);
		}
	}
	const first = states.keys().next().value;
	assert.match(states.get(first), /^[01]{2}$/);
	assert.equal(time - first, 250e9);
	const frames = [];
	let prev = states.get(first);
	let bits;
	let rise;
	for (const [stamp, curr] of states) {
		if (prev === '11' && curr === '01') {
			bits = '';
			rise = undefined;
		}
		else if (prev === '01' && curr === '11' && bits) {
			// The final rising edge sets up STOP.
			assert.equal(bits.length % 9, 1);
			const words = bits.match(/.{9}/g);
			frames.push({
				bytes: words.map(w => Number.parseInt(w.slice(0, 8), 2)),
				acks: words.map(w => w[8]).join(''),
			});
			bits = undefined;
		}
		else if (bits !== undefined && prev[1] === '0' && curr[1] === '1') {
			if (rise !== undefined)
				assert.equal(stamp - rise, 10e6);
			rise = stamp;
			bits += curr[0];
		}
		prev = curr;
	}
	return frames;
}

for (const [file, expected] of [[process.env.COSIM_VCD_COLD, '22.50'], [process.env.COSIM_VCD_HOT, '30.50']]) {
	if (!file)
		continue;
	test(`独立回放 250 ms 的 SHT31 实采波形，校验 100 kHz、应答及温湿度 ${expected}`, () => {
		const frames = replay(readFileSync(file, 'utf8'));
		assert.equal(frames.length, 16);
		const reads = frames.filter(f => f.bytes[0] === 0x89);
		assert.equal(reads.length, 8);
		for (const frame of frames) {
			const [address, ...payload] = frame.bytes;
			if (address === 0x88) {
				assert.deepEqual(payload, [0x24, 0]);
				assert.equal(frame.acks, '000');
				continue;
			}
			assert.equal(address, 0x89);
			assert.equal(frame.acks, '0000001');
			assert.equal((checkWord(...payload.slice(0, 3)) * 175 / 65535 - 45).toFixed(2), expected);
			assert.equal((checkWord(...payload.slice(3)) * 100 / 65535).toFixed(2), '45.00');
		}
	});
}
