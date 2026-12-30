import assert from 'node:assert/strict';

// Independent of the sensor model. Validate the two bytes and the actual
// check byte observed on the wire as a single codeword.
export function checkWord(hi, lo, check) {
	let remainder = 0xFF;
	for (const byte of [hi, lo, check]) {
		assert.ok(Number.isInteger(byte) && byte >= 0 && byte <= 255);
		remainder ^= byte;
		for (let i = 0; i < 8; i++)
			remainder = (remainder << 1) ^ (remainder & 128 ? 0x131 : 0);
	}
	assert.equal(remainder, 0);
	return hi * 256 + lo;
}
