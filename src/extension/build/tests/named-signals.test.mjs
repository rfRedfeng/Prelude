import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/instrument-wires.ts';
import { connectNamedSignals } from '../../src/named-signals.ts';

const wire = (net, ...line) => ({ net, line });

function fixture(placements) {
	const symbols = [];
	const components = {};
	for (const [ref, x, y, ...terminals] of placements) {
		const uid = `part-${ref}`;
		const pins = terminals.map(([x, y], i) => ({ x, y, number: String(i + 1) }));
		symbols.push({ ref, uid, x, y, pins });
		components[uid] = {
			props: { Designator: ref },
			pinInfoMap: Object.fromEntries(pins.map(({ number }, i) => [number, { number, net: terminals[i][2] }])),
		};
	}
	return { symbols, components };
}

// Follow physical segment endpoints only. An identical label must never
// cause an otherwise unreachable endpoint to appear in this set.
function reachable(w, x, y) {
	const seen = new Set([`${x},${y}`]);
	for (const key of seen) {
		for (const [a, b, c, d] of routes(w)) {
			if (key === `${a},${b}`)
				seen.add(`${c},${d}`);
			if (key === `${c},${d}`)
				seen.add(`${a},${b}`);
		}
	}
	return seen;
}

test('双线总线分别绕过主控上下方，保留支路、传感器焊盘与原始线段', () => {
	const { symbols, components } = fixture([
		['U1', 120, 140, [80, 180, '3V3'], [80, 150, 'SDA'], [80, 140, 'SCL'], [80, 130, 'OUT'], [160, 100, 'GND']],
		['U2', 430, 145, [390, 165, 'SDA'], [390, 155, 'GND'], [390, 135, 'SCL'], [470, 155, '3V3']],
		['R1', 330, 135, [310, 135, '3V3'], [350, 135, 'SCL']],
		['R2', 330, 165, [310, 165, '3V3'], [350, 165, 'SDA']],
	]);
	const lines = [
		wire('SCL', 45, 140, 80, 140),
		wire('SDA', 45, 150, 80, 150),
		wire('SDA', 390, 165, 350, 165),
		wire('SCL', 390, 135, 350, 135),
		wire('3V3', 40, 180, 80, 180),
		wire('GND', 160, 100, 190, 100),
		wire('3V3', 310, 135, 270, 135),
		wire('3V3', 310, 165, 300, 165),
		wire('GND', 355, 155, 390, 155),
		wire('3V3', 470, 155, 490, 155),
		wire('OUT', [80, 130, 25, 130], [25, 130, 25, 60], [25, 60, 90, 60]),
	];
	const original = structuredClone({ lines, symbols, components });
	for (const source of [lines, lines.toReversed()]) {
		const result = connectNamedSignals(source, symbols, components);
		assert.equal(result.length, source.length - 2);
		assert.deepEqual(connectNamedSignals(result, symbols, components), result);
		for (const [net, y, end] of [['SCL', 140, 135], ['SDA', 150, 165]]) {
			const route = result.find(w => w.net === net);
			const segments = routes(route);
			for (const w of source.filter(w => w.net === net))
				assert.ok(segments.some(s => s.every((n, i) => n === w.line[i])));
			const seen = reachable(route, 80, y);
			assert.ok(seen.has(`350,${end}`) && seen.has(`390,${end}`));
			const bypass = segments.findIndex(([x, a, u, b]) => a === b && Math.min(x, u) < 80 && Math.max(x, u) > 160);
			assert.ok(bypass >= 0);
			assert.ok(net === 'SCL' ? segments[bypass][1] < 60 : segments[bypass][1] > 180);
			segments.splice(bypass, 1);
			assert.equal(reachable({ net, line: segments }, 80, y).has(`390,${end}`), false);
		}
	}
	assert.deepEqual({ lines, symbols, components }, original);
});

test('三段同名信号按实际间隙直连，已有公共端点不重复画线', () => {
	const { symbols, components } = fixture([
		['A', 0, 0, [0, 0, 'TX']],
		['B', 40, 0, [40, 0, 'TX']],
		['C', 100, 0, [100, 0, 'TX']],
	]);
	const lines = [wire('TX', 0, 0, 20, 0), wire('TX', 20, 0, 40, 0), wire('TX', 100, 0, 80, 0)];
	const result = connectNamedSignals(lines, symbols, components);
	assert.equal(result.length, 1);
	assert.equal(routes(result[0]).length, 4);
	assert.ok(reachable(result[0], 0, 0).has('100,0'));
});

test('单根信号、未命名线、自动编号与独立电源标记均保持不变', () => {
	const lines = [wire('RX', 0, 0, 10, 0)];
	for (const net of ['', '$1N19', 'GND', '3V3', '3.3V', '+3.3V', '+3V3', 'VCC', '5V']) {
		lines.push(wire(net, 10, 10, 20, 10), wire(net, 40, 10, 60, 10));
	}
	lines.at(-1).supply = { x: 60, y: 10, rotation: 0 };
	assert.deepEqual(connectNamedSignals(lines, [], {}), lines);
});

test('网名相同但原引脚缺失、接错、未在端点或线组内部断开时拒绝补线', () => {
	const { symbols, components } = fixture([['U1', 0, 0, [0, 0, 'D']], ['U2', 100, 0, [100, 0, 'D']]]);
	const join = w => connectNamedSignals([wire('D', 0, 0, 10, 0), w], symbols, components);
	assert.throws(() => join(wire('D', 60, 0, 80, 0)), /无原图引脚/);
	assert.throws(() => join(wire('D', 80, 0, 120, 0)), /端点/);
	assert.throws(() => join(wire('D', [100, 0, 80, 0], [50, 0, 40, 0])), /断开/);
	components['part-U2'].pinInfoMap[1].net = 'CLK';
	assert.throws(() => join(wire('D', 80, 0, 100, 0)), /引脚网表/);
});

test('绕过其他网络和悬空焊盘，被封闭时拒绝跨越或搭接', () => {
	const { symbols, components } = fixture([
		['A', 0, 0, [0, 0, 'D']],
		['B', 100, 0, [100, 0, 'D']],
		['C', 50, 0, [50, 0, '']],
	]);
	const lines = [wire('D', 0, 0, 10, 0), wire('D', 100, 0, 90, 0)];
	const join = extra => connectNamedSignals([...lines, ...extra], symbols, components);
	for (const other of [[], [wire('OUT', 50, -10, 50, 10)]]) {
		const [connected] = join(other);
		assert.ok(reachable(connected, 0, 0).has('100,0'));
		assert.ok(routes(connected).every(([a, b, c, d]) => Math.min(a, c) > 50 || Math.max(a, c) < 50 || (b === d && Math.abs(b) > 10)));
	}
	assert.throws(() => join([wire('OUT', 10, 0, 20, 0)]), /共享/);
	const wall = wire('OUT', [-10, -10, 20, -10], [20, -10, 20, 10], [20, 10, -10, 10], [-10, 10, -10, -10]);
	assert.throws(() => join([wall]), /无法避开/);
});
