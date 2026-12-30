import assert from 'node:assert/strict';
import test from 'node:test';
import { adjust } from '../../src/adjustments.ts';
import { convert } from '../../src/board.ts';
import { defaults, solve } from '../../src/circuit.ts';
import { Environment } from '../../src/environment.ts';
import { definition } from '../../src/registry.ts';
import { fixture, symbols } from './fixture.mjs';

function context() {
	const p = fixture();
	const board = convert(symbols(p), p.components, p.wires.map(([line, net]) => ({ line, net })));
	const records = [];
	return {
		board,
		standalone: false,
		electrical: defaults(),
		settings: new Map(),
		variations: new Map(),
		records,
		record: message => records.push(message),
	};
}

const uid = 'sensor-instance';
const input = (value, name = 'temperature') => ({ type: 'input', uid, value, name });
const variation = config => ({ type: 'variation', uid, config });
const config = {
	periodMs: 100,
	seed: 777,
	ranges: [{ name: 'temperature', min: 20, max: 30 }, { name: 'humidity', min: 40, max: 60 }],
};

function withSensor() {
	const ctx = context();
	const profile = 'sensirion.sht31-dis-b2';
	ctx.board.sensors = [{ uid, ref: 'TH4', profile }];
	const fields = definition(profile).inputs.map(i => ({ ...i, value: i.initial }));
	ctx.settings.set(uid, fields);
	return { ctx, fields };
}

test('传感器输入可在停机时设置，拒绝越界、错实例和无效的随机参数', () => {
	const { ctx, fields } = withSensor();
	assert.equal(adjust(input(29.5), ctx).kind, 'sensor');
	assert.equal(fields[0].value, 29.5);
	assert.equal(adjust({ ...input(0), uid: 'unknown' }, ctx), undefined);
	for (const cmd of [input(-41), input(126), input(Number.NaN), input(0, 'unsupported'), variation({ ...config, periodMs: 1 }), variation({ ...config, seed: 0 })])
		assert.equal(adjust(cmd, ctx).kind, 'error');
	ctx.session = { board: { sensors: [{ uid: 'new' }] }, sensorFor: () => undefined };
	assert.equal(adjust(input(15), ctx), undefined);
	assert.equal(fields[0].value, 29.5);
	assert.equal(ctx.variations.size, 0);
	assert.deepEqual(ctx.records, ['TH4 · 设置模型输入 temperature = 29.5']);
});

test('定时随机使用 CPU 仿真时间，手动切回保留最后一次环境读数', () => {
	const { ctx, fields } = withSensor();
	const inputs = structuredClone(fields);
	const environment = new Environment(inputs, (name, value) => {
		inputs.find(i => i.name === name).value = value;
		return true;
	});
	let us = 750;
	ctx.session = { board: ctx.board, sensorFor: id => id === uid && { inputs, environment }, cpu: { cycles: () => us * 80, cycles_per_us: () => 80 } };
	assert.equal(adjust(variation(config), ctx).kind, 'sensor');
	assert.deepEqual(ctx.variations.get(uid), config);
	assert.equal(adjust(input(28), ctx).kind, 'error');
	assert.equal(environment.events[0].simUs, us);
	environment.advance(us + 99999);
	assert.equal(environment.count, 1);
	us += 100000;
	environment.advance(us);
	assert.equal(environment.count, 2);
	assert.notDeepEqual(inputs, fields);
	const last = structuredClone(inputs);
	assert.equal(adjust(variation(null), ctx).kind, 'sensor');
	assert.equal(ctx.variations.has(uid), false);
	assert.deepEqual(fields, last);
	environment.advance(us + 100000);
	assert.deepEqual(inputs, last);
	assert.equal(adjust(input(80, 'humidity'), ctx).kind, 'sensor');
	assert.equal(inputs[1].value, 80);
	assert.deepEqual(ctx.records.slice(0, 2), ['TH4 · 定时随机', 'TH4 · 切换手动']);
});

const load = (value, id = 'instance-R1') => ({ type: 'electrical', uid: id, value });

test('直流调节验证副本后才提交，电源和串联电阻改变负载，失败不替换旧设置', () => {
	const ctx = context();
	const supply = value => load(value, ctx.board.mcu.uid);
	const current = electrical => solve(ctx.board, new Set(), 16, 16, electrical).currents.get('instance-D7');
	const base = ctx.electrical;
	const lowered = adjust(supply(3.1), ctx);
	assert.equal(lowered.kind, 'dc');
	assert.equal(base.vdd, 3.3);
	ctx.electrical = lowered.electrical;
	assert.ok(current(ctx.electrical) < current(base));
	let synced;
	ctx.session = { sync: next => synced = next };
	const reduced = adjust(load(1000), ctx);
	assert.equal(reduced.electrical, synced);
	assert.ok(current(synced) < current(ctx.electrical));
	assert.equal(ctx.electrical.resistance.size, 0);
	assert.equal(adjust(load(2, 'missing'), ctx), undefined);
	assert.equal(adjust(load(0), ctx).kind, 'error');
	assert.equal(adjust(supply(4), ctx).kind, 'error');
	ctx.session.sync = () => {
		throw new Error('引脚悬空');
	};
	assert.deepEqual(adjust(load(570), ctx), { kind: 'error', message: '引脚悬空' });
	assert.equal(ctx.electrical.resistance.size, 0);
	assert.deepEqual(ctx.records, ['直流模型 · U9 → 3.1 V', '直流模型 · R1 → 1000 Ω']);
});

test('联算供电固定，运行时电阻按内核确认更新并清除过期电流和压降', () => {
	const ctx = context();
	ctx.standalone = true;
	assert.match(adjust(load(3.1, ctx.board.mcu.uid), ctx).message, /图上电源/);
	assert.match(adjust(load(0.5), ctx).message, /1 Ω/);
	ctx.electrical = adjust(load(2200), ctx).electrical;
	const state = solve(ctx.board, new Set(), 16, 16, ctx.electrical);
	const id = 'instance-R1';
	const item = state.loads.find(p => p.uid === id);
	const engine = {
		setLoad(uid, value) {
			assert.equal(uid, id);
			assert.equal(ctx.electrical.resistance.get(uid), 2200);
			if (value !== 330)
				throw new Error('负载无效');
		},
	};
	ctx.session = { engine, electrical: ctx.electrical, state };
	const previous = structuredClone(item);
	assert.equal(adjust(load(Infinity), ctx).kind, 'error');
	assert.deepEqual(item, previous);
	assert.equal(adjust(load(330), ctx), undefined);
	assert.equal(ctx.electrical.resistance.get(id), 330);
	assert.equal(item.r, 330);
	assert.equal(item.ma, null);
	assert.equal(item.drop, null);
	assert.deepEqual(ctx.records, ['联算电阻 · R1 → 2200 Ω', '联算电阻调整 · 330 Ω']);
});

test('定时随机按字段控制单次幅度，边界内持续变化，0 保持当前值', () => {
	const { ctx, fields } = withSensor();
	const inputs = structuredClone(fields);
	const environment = new Environment(inputs, (name, value) => {
		inputs.find(i => i.name === name).value = value;
		return true;
	});
	const device = { inputs, environment };
	ctx.session = { board: ctx.board, sensorFor: () => device, cpu: { cycles: () => 0, cycles_per_us: () => 80 } };
	const settings = { periodMs: 100, ranges: [{ name: 'temperature', min: 20, max: 30, maxStep: 2 },
		{ name: 'humidity', min: 0, max: 100, maxStep: 0 }] };
	for (const maxStep of [-1, NaN, Infinity, null, '2', 1.01, 166]) {
		const bad = structuredClone(settings);
		bad.ranges[0].maxStep = maxStep;
		assert.equal(adjust(variation(bad), ctx).kind, 'error');
	}
	assert.equal(adjust(input(30), ctx).kind, 'sensor');
	assert.equal(adjust(variation(settings), ctx).kind, 'sensor');
	for (let i = 1; i <= 500; ++i) {
		const before = inputs[0].value;
		environment.advance(i * 100000);
		const t = inputs[0].value;
		assert.ok(t >= 20 && t <= 30 && t !== before && Math.abs(t - before) <= 2.000001);
		assert.equal(inputs[1].value, fields[1].value);
	}
	const latest = inputs[0].value;
	const update = structuredClone(settings);
	update.ranges[0].maxStep = 0;
	update.ranges[1].maxStep = 0.1;
	assert.equal(adjust(variation(update), ctx).kind, 'sensor');
	environment.advance(100000);
	assert.equal(inputs[0].value, latest);
	assert.ok(Math.abs(Math.abs(inputs[1].value - fields[1].value) - 0.1) < 0.000001);
});

test('小数输入不因取整超出单次上限，固定范围优先', () => {
	const inputs = [{ name: 'pressure', min: 300, max: 1100, value: 1013.25 }];
	const env = new Environment(inputs, (_, value) => { inputs[0].value = value; return true; });
	const range = { name: 'pressure', min: 1013.2, max: 1013.3, maxStep: 0.1 };
	env.configure(0, inputs, { periodMs: 100, ranges: [range] });
	env.advance(100000);
	assert.ok([1013.2, 1013.3].includes(inputs[0].value));
	env.configure(0, inputs, { periodMs: 100, ranges: [{ ...range, min: 1013.3 }] });
	env.advance(100000);
	assert.equal(inputs[0].value, 1013.3);
});
