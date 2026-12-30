import assert from 'node:assert/strict';
import test from 'node:test';
import { decode } from '../../../core/measurement/decode.mjs';
import { Recorder } from '../../src/signals/recorder.ts';

const clips = [
	{ channel: 'GND', net: 'ref', label: 'R7.1' },
	{ channel: 'D0', net: 'pad', label: 'Q2.1' },
	{ channel: 'D3', net: 'b', label: 'Q2.2' },
];
const options = { x: 1, y: 2, threshold: 1.65 };

test('探头按参考电势采集，门限只影响 VCD，缺失节点保留未知值', async () => {
	const r = new Recorder();
	assert.throws(() => r.begin(clips.slice(1)), /GND/);
	r.request(5);
	r.begin(clips);
	const nodes = new Map([['ref', 0.25], ['pad', 1.875]]);
	r.observe(0, nodes);
	r.observe(200, nodes);
	nodes.set('b', 3.5);
	r.observe(250, nodes);
	nodes.set('pad', 2);
	r.observe(250, nodes);
	const { id } = r.status().segment;
	assert.equal(r.chunk(id, 0), undefined);
	r.advance(5e9);
	assert.deepEqual(r.chunk(id, 0).rows, [[0, 1.625, null, null, null], [250, 1.75, null, null, 3.25]]);
	assert.equal(await r.export(id, 'csv').text(), 'time_ps,D0_V,D3_V\n0,1.625,\n250,1.75,3.25\n5000000000,1.75,3.25\n');
	assert.match(await r.export(id, 'vcd', 1.65).text(), /#0\n0!\nx\$\n#250\n1!\n1\$/);
	assert.match(await r.export(id, 'vcd', 1.5).text(), /#0\n1!\nx\$\n#250\n1\$/);
	assert.throws(() => r.export(id, 'vcd', 0), /门限/);
	r.request(50);
	r.advance(6e9);
	r.stop();
	assert.equal(r.status().segment.end, 6e9);
	assert.equal(r.status().segment.count, 1);
	assert.equal(r.chunk(id, 0), undefined);
});

test('高密度模拟电压占满缓存后保留原始起点和实际终点', () => {
	const r = new Recorder();
	r.begin(clips);
	r.request(5000);
	const nodes = new Map([['ref', 0]]);
	for (let i = 0; i < 65540; i++)
		r.observe(i, nodes.set('pad', i / 1e5));
	const t = r.status().segment;
	assert.ok(t.done && t.full);
	assert.equal(t.end, 65535);
	assert.equal(t.count, 65536);
	assert.equal(r.chunk(t.id, 127).rows.at(-1)[0], t.end);
	assert.equal(r.chunk(t.id, 0).rows[0][0], 0);
	assert.equal(r.chunk(t.id, 128), undefined);
});

test('SPI 由手选采样沿和片选限定，未选择协议时不会输出任何帧', () => {
	for (const mode of [0, 1, 2, 3]) {
		const idle = mode >> 1;
		const rows = [[0, 0, idle * 3.3, 0]];
		for (let i = 0; i < 8; i++) {
			const v = (0xB2 >> (7 - i)) & 1;
			for (const edge of [0, 1])
				rows.push([rows.length, (edge === (mode & 1) ? v : 1 - v) * 3.3, (idle ^ (1 - edge)) * 3.3, 0]);
		}
		const opts = { ...options, cs: 3, mode, protocol: 'spi' };
		assert.equal(decode(rows, 17, opts)[0].data, 'B2');
		assert.equal(decode(rows, 17, options).length, 0);
		assert.equal(decode(rows, 17, { ...opts, mode: mode ^ 1 })[0].data, '4D');
		rows[4][3] = 3.3;
		assert.equal(decode(rows, 17, opts).length, 0);
	}
});

test('UART 8N1 在位中心读取，截断、断线、停止位异常和错误通道可区分', () => {
	const bits = [1, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1];
	const rows = bits.map((v, i) => [i * 1e7, v * 3.3, 3.3]);
	const opts = { ...options, protocol: 'uart', baud: 1e5 };
	const end = 11e7;
	assert.equal(decode(rows, end, opts)[0].data, '2D');
	assert.equal(decode(rows, 10e7, opts).length, 0);
	assert.equal(decode(rows, end, { ...opts, x: 2 }).length, 0);
	rows[10][1] = 0;
	assert.equal(decode(rows, end, opts)[0].check, '帧错误');
	rows[4][1] = null;
	assert.equal(decode(rows, end, opts).length, 0);
});
