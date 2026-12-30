import {readFileSync} from 'node:fs';
import {createHost} from '../../../cli/assembly.mjs';
import {experiment} from '../../../cli/input.mjs';
import {Recorder} from '../../../core/measurement/recorder.ts';
import {decode} from '../../../core/measurement/decode.mjs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const root = fileURLToPath(new URL('../../../lab/stm32-f4/', import.meta.url));
const data = {
	circuit: json('../sensor-buses/module.circuit.json'),
	assets: json('../../../lab/stm32-f4/protocols.assets.json'),
};
const recorder = new Recorder();
recorder.begin(['GND', 'SCK', 'MOSI', 'DHT_DATA', 'MISO'].map((net, i) =>
	({ net, channel: i ? 'D' + (i - 1) : 'GND', label: net })));
recorder.request(50);
const session = await createHost().app.createSession(experiment(data, root), { recorder });
try {
	session.advanceTo(50000);
	const { segment } = recorder.status();
	const { rows } = recorder.chunk(segment.id, 0);
	assert.equal(rows.length, segment.count);
	for (const [opts, expected] of [
		[{ protocol: 'can', x: 4, bitrate: 125000 }, ['A5 00 5A']],
		[{ protocol: 'rs485', x: 3, baud: 9600 }, ['01 03 00 00 00 0A C5 CD']],
		[{ protocol: 'i2s', x: 1, y: 2, ws: 3, bits: 16 }, ['1235', 'ABCE']],
		[{ protocol: 'i3c', x: 1, y: 2 }, ['12 A7', '80 5A']],
	]) {
		const frames = decode(rows, segment.end, { threshold: 1.65, ...opts });
		assert.deepEqual(frames.map(f => f.data), expected);
		for (const f of frames) {
			assert.doesNotMatch(f.check, /错误|超时|无 ACK|NACK/);
			console.log(opts.protocol, f.label, f.data, f.check);
		}
	}
}
finally {
	session.stop();
}
