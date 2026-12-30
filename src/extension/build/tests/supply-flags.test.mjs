import assert from 'node:assert/strict';
import test from 'node:test';
import { plan } from '../../src/devices.ts';
import { applySupplyFlags } from '../../src/supply-flags.ts';

function board(wires, pads = []) {
	const pins = pads.map(([x, y]) => ({ x, y }));
	return { mcu: { x: 100, pins }, switches: [], leds: [], resistors: [], wires };
}

const wire = (line, net = '') => ({ line, net });
const flag = (x, y, net = '3V3', rotation = 0) => ({ x, y, net, rotation });

test('电源标记落在同一折线的公共拐点，两个线头均已接主控', () => {
	const lines = [wire([[20, 40, 60, 40], [20, 40, 20, 30], [20, 30, 60, 30]], '3V3')];
	const pads = [[60, 40], [60, 30]];
	assert.throws(() => plan(board(lines, pads)), /独立电源端点/);
	const input = structuredClone(lines);
	const annotated = applySupplyFlags(lines, [flag(20, 40, '3V3', 90)]);
	assert.deepEqual(annotated[0].supply, { x: 20, y: 40, rotation: 90 });
	const { devices, wires } = plan(board(annotated, pads));
	assert.deepEqual(devices, [{ uid: '@V1', ref: 'V1', model: 'V', x: 10, y: 40, rotation: 0, value: '3.3V', anchors: [[20, 40]] }]);
	assert.deepEqual(wires[0].line, input[0].line.flat());
	assert.deepEqual(lines, input);
});

test('无名线按真实锚点和源图方向放置 Rail、Ground，保留普通信号线', () => {
	const lines = [
		wire([20, 60, 20, 30]),
		wire([40, 60, 50, 60]),
		wire([60, 60, 60, 80]),
		wire([80, 60, 70, 60]),
		wire([110, 20, 110, 30]),
		wire([130, 20, 120, 20]),
		wire([150, 20, 150, 10]),
		wire([170, 20, 180, 20]),
		wire([0, 0, 200, 0], 'SDA'),
	];
	const flags = ['3V3', '+3V3', '3.3V', '+3.3V'].map((net, i) => flag(20 + 20 * i, 60, net, 90 * i));
	for (let i = 0; i < 4; i++)
		flags.push(flag(110 + 20 * i, 20, 'GND', 90 * i));
	const wires = applySupplyFlags(lines, flags.toReversed());
	assert.deepEqual(wires.map(w => w.net), [...flags.map(f => f.net), 'SDA']);
	assert.deepEqual(wires.at(-1), lines.at(-1));
	const { devices } = plan(board(wires));
	assert.deepEqual(devices.map(d => [d.model, d.x, d.y, d.rotation]), [
		['V', 20, 70, 90],
		['V', 30, 60, 0],
		['V', 60, 50, 270],
		['V', 90, 60, 180],
		['G', 110, 20, 0],
		['G', 130, 20, 270],
		['G', 150, 20, 180],
		['G', 170, 20, 90],
	]);
	assert.deepEqual(devices.map(d => d.anchors), flags.map(f => [[f.x, f.y]]));
	assert.ok(lines.slice(0, 8).every(w => !w.net && !w.supply));
});

test('无标记沿用独立端点推断，电源别名不改写原网络名', () => {
	const lines = [wire([20, 10, 50, 10], '3.3V'), wire([130, 10, 150, 10], '3V3'), wire([50, 0, 20, 0], 'GND')];
	const { devices } = plan(board(applySupplyFlags(lines, []), [[50, 10], [130, 10], [50, 0]]));
	assert.deepEqual(devices.map(d => [d.model, d.x, d.y, d.rotation]), [['V', 10, 10, 0], ['V', 160, 10, 180], ['G', 20, 0, 0]]);
	assert.equal(applySupplyFlags(lines, [flag(20, 10, '+3V3', 90)])[0].net, '3.3V');
});

test('拒绝悬空、线段中部、交叉而无接点、多个网络共点、重复与冲突', () => {
	const a = wire([0, 10, 20, 10]);
	const b = wire([10, 0, 10, 20]);
	for (const f of [flag(50, 50), flag(5, 10), flag(10, 10)])
		assert.throws(() => applySupplyFlags([a, b], [f]), /唯一/);
	assert.throws(() => applySupplyFlags([a, wire([0, 10, 0, 20])], [flag(0, 10)]), /唯一/);
	assert.throws(() => applySupplyFlags([a], [flag(0, 10), flag(20, 10)]), /重复/);
	assert.throws(() => applySupplyFlags([a], [flag(0, 10), flag(20, 10, 'GND')]), /冲突/);
	for (const net of ['GND', 'SDA', '5V'])
		assert.throws(() => applySupplyFlags([{ ...a, net }], [flag(0, 10)]), /冲突/);
	for (const net of ['5V', 'VCC', '1V8', ''])
		assert.throws(() => applySupplyFlags([a], [flag(0, 10, net)]), /不支持/);
	for (const f of [flag(0, 10, 'GND', 45), flag(Number.NaN, 10)])
		assert.throws(() => applySupplyFlags([a], [f]), /无效/);
	assert.deepEqual(a, wire([0, 10, 20, 10]));
});
