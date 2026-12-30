import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { convert, resistance } from '../../src/board.ts';
import { solve } from '../../src/circuit.ts';
import { describeConnections } from '../../src/report.ts';
import { checkImage } from '../../src/session.ts';
import { fixture, part, pin, symbols } from './fixture.mjs';

const convertPage = p => convert(symbols(p).reverse(), p.components, p.wires);
const lamp = p => solve(convertPage(p), new Set(), 16, 48).currents.get('instance-D7');

test('保留几何、导线与实体脚号，可仅按料号匹配，顺序无关', () => {
	const page = fixture();
	part(page, 'U9').props = { 'Designator': 'U9', 'Supplier Part': 'C2934560' };
	const b = convertPage(page);
	assert.equal(b.parts.length, 7);
	assert.equal(b.gpio.get(4), 'A');
	assert.equal(b.mcu.mirror, true);
	assert.equal(b.mcu.rotation, 90);
	assert.deepEqual(b.wires, page.wires);
	assert.equal(b.leds.length, 2);
	assert.equal(solve(b, new Set(), 0, 0).levels.get(0), false);
	assert.equal(solve(b, new Set(['instance-K1']), 0, 0).levels.get(0), true);
});

test('阻值、断线、反接、0Ω 跳线及恢复均参与求解', () => {
	const p = fixture();
	const r = part(p, 'R1').props;
	const original = lamp(p);
	assert.ok(Math.abs(original - 1300 / 370) < 1e-6);
	r.Value = '1k';
	assert.ok(lamp(p) < original);
	r.Value = '0R';
	assert.ok(lamp(p) > original);
	r.Value = '330Ω';
	pin(p, 'D7', 1).net = 'L1';
	pin(p, 'D7', 2).net = 'GND';
	assert.equal(lamp(p), 0);
	pin(p, 'D7', 1).net = 'GND';
	pin(p, 'D7', 2).net = '';
	pin(p, 'R1', 1).net = '';
	assert.equal(lamp(p), 0);
	pin(p, 'D7', 2).net = pin(p, 'R1', 1).net = 'L1';
	assert.equal(lamp(p), original);
	assert.deepEqual(['0Ω', '4k7', '2R2', '1M', '1mΩ'].map(resistance), [0, 4700, 2.2, 1e6, 0.001]);
	for (const value of ['10uF', '', '0.4R2', '-100']) assert.throws(() => resistance(value));
});

test('拒绝未知型号、极性冲突、重复实例、跨页和错误引脚', () => {
	const p = fixture();
	part(p, 'D7').props['Manufacturer Part'] = 'unknown';
	pin(p, 'D3', 2).name = 'K';
	assert.throws(() => convertPage(p), /D3.*极性[\s\S]*D7.*缺模型/);
	assert.throws(() => convert([], p.components, []), /不在当前页/);
	assert.throws(() => convert([...symbols(p), ...symbols(p)], p.components, []), /实例重复/);
	pin(p, 'U9', 3).name = 'IO5';
	assert.throws(() => convertPage(p), /应为 IO4/);
});

test('短路、冲突和不确定区阻止继续', () => {
	const p = fixture();
	pin(p, 'R9', 1).net = '3V3';
	pin(p, 'R9', 2).net = 'GND';
	part(p, 'R9').props.Value = '0Ω';
	assert.throws(() => lamp(p), /短路/);
	const q = fixture();
	pin(q, 'U9', 3).net = 'GND';
	assert.throws(() => lamp(q), /冲突/);
	const z = fixture();
	pin(z, 'R1', 1).net = '3V3';
	pin(z, 'R1', 2).net = 'key';
	part(z, 'R1').props.Value = '10k';
	assert.throws(() => lamp(z), /不确定区/);
});

test('独立联算预检保留分压，不注入过渡区电平，短路仍拒绝', () => {
	const page = fixture();
	pin(page, 'R1', 1).net = '3V3';
	pin(page, 'R1', 2).net = 'key';
	part(page, 'R1').props.Value = '10k';
	const board = convertPage(page);
	assert.throws(() => solve(board, new Set(), 0, 0), /不确定区/);
	board.portSimulation = true;
	const dc = solve(board, new Set(), 0, 0);
	assert.ok(Math.abs(dc.ports.get(0).volts - 1.65) < 1e-6);
	assert.ok(!dc.levels.has(0));
	assert.match(dc.warnings.join(' '), /GPIO0.*不确定区.*未注入/);
	assert.equal(solve(board, new Set(['instance-K1']), 0, 0).levels.get(0), true);
	board.resistors.find(p => p.ref === 'R9').ohms = 0;
	assert.throws(() => solve(board, new Set(['instance-K1']), 0, 0), /短路/);
});

test('同一主控两脚共网无负载，接线表列出对端且不包含本脚', () => {
	const page = fixture();
	pin(page, 'U9', 3).net = pin(page, 'U9', 4).net = 'shared';
	const board = convertPage(page);
	board.portSimulation = true;
	const { pins } = describeConnections(board, board);
	assert.deepEqual(pins.find(p => p.io === 4).peers, [{ ref: 'U9', pad: '4', role: 'IO5' }]);
	assert.deepEqual(pins.find(p => p.io === 5).peers, [{ ref: 'U9', pad: '3', role: 'IO4' }]);
	assert.throws(() => solve(board, new Set(), 16, 48), /冲突/);
});

test('固件启动头、芯片、段长度与校验', () => {
	const bytes = readFileSync('dist/leds.bin');
	checkImage(bytes);
	assert.throws(() => checkImage(bytes.subarray(0, 64)), /不完整/);
	const copy = Uint8Array.from(bytes);
	copy[44] ^= 1;
	assert.throws(() => checkImage(copy), /校验/);
	copy[12] = 9;
	assert.throws(() => checkImage(copy), /不匹配/);
});

test('端口电压按负载求解，输出有方向，高阻不伪报为 0 V', () => {
	const board = convertPage(fixture());
	const run = (vdd, r) => solve(board, new Set(), 16, 16, { vdd, resistance: new Map([['instance-R1', r]]) });
	const light = run(3.3, 330);
	const output = light.ports.get(4);
	assert.equal(output.drive, 3.3);
	assert.ok(Math.abs(output.ma - 1300 / 370) < 1e-6);
	assert.ok(Math.abs(output.volts - (3.3 - output.ma * 0.03)) < 1e-7);
	assert.equal(light.ports.get(5).volts, null);
	assert.ok(run(3.3, 1000).ports.get(4).volts > output.volts);
	assert.ok(run(3, 330).ports.get(4).ma < output.ma);
	assert.throws(() => run(3.3, 0), /非零/);
	assert.throws(() => run(4, 330), /供电/);
	const sink = solve(board, new Set(['instance-K1']), 0, 0);
	assert.equal(sink.ports.get(0).volts, 3.3);
});
