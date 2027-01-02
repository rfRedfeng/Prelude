import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleCircuit, createEnvironment, installPassives } from '../../core/api/index.ts';
import { Network } from '../../core/solver/network.ts';
import timer from '../../core/circuit/examples/ne555.json' with { type: 'json' };
import amplifier from '../../core/circuit/examples/opamp.json' with { type: 'json' };

const models = createEnvironment();
installPassives(models);
const mhz = 100;
const part = (uid, profile, terminals, values = {}) => ({ uid, ref: uid, profile, terminals, version: 1, ...values });
const R = (uid, P, N, ohms) => part(uid, 'generic.resistor', { P, N }, { ohms });
const C = farads => part('C1', 'generic.capacitor', { P: 'Y', N: 'GND' }, { farads });
const L = henries => part('L1', 'generic.inductor', { P: '5V', N: 'Y' }, { henries });
function circuit(parts) {
	const { board, electrical } = assembleCircuit({ version: 1, supply: timer.supply, parts }, models);
	const net = new Network(board, electrical, mhz);
	let tick = 0;
	const settle = () => net.drive([], new Set(), tick);
	settle();
	return {
		settle,
		volts: (node = 'Y') => net.voltage(node, 'GND'),
		ma(ref) {
			if (!board.resistors.some(p => p.uid === ref)) return net.measurements().find(b => b.ref === ref).ma;
			let out;
			net.terminalCurrents((uid, pin, ma) => {
				if (uid === ref && pin === 2) out = ma;
			});
			return out;
		},
		until(us, maxTicks = Infinity, sample) {
			const end = Math.round(us * mhz);
			while (tick < end) {
				assert.ok(net.next > tick);
				tick = Math.min(end, net.next, tick + maxTicks);
				net.advance(tick);
				sample?.(tick / mhz);
			}
		},
	};
}
function near(actual, expected, tolerance) {
	assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
		[actual, expected, tolerance].join(' / '));
}

test('分压器带并联负载，电压、电流、耗散功率符合独立直流解', () => {
	const b = circuit([R('R1', '5V', 'Y', 1000), R('R2', 'Y', 'GND', 3000), R('R3', 'Y', 'GND', 6000)]);
	const i = 5 / (1000 + 1 / (1 / 3000 + 1 / 6000));
	near(b.volts(), 5 - 1000 * i, 1e-7);
	near(b.ma('R1'), 1000 * i, 1e-7);
	near(b.ma('R1'), b.ma('R2') + b.ma('R3'), 1e-7);
	near(5 * i, [1000, 3000, 6000].reduce((p, r, k) => p + r * (b.ma('R' + (k + 1)) / 1000) ** 2, 0), 1e-9);
});

test('RC 与 RL 在一个时间常数处对照指数解，步长上限减半时误差收敛', t => {
	for (const [name, parts, tau, full, read, step, tol] of [
		['RC (V)', [R('R1', '5V', 'Y', 1000), C(1e-6)], 1000, 5, b => b.volts(), 256, 0.005],
		['RL (mA)', [L(0.01), R('R1', 'Y', 'GND', 100)], 100, 50, b => b.ma('L1'), 10, 0.025],
	]) {
		const exact = full * -Math.expm1(-1);
		const samples = [Infinity, step, step / 2].map(max => {
			const b = circuit(parts);
			b.until(tau, max);
			const value = read(b);
			near(value, exact, tol);
			return value;
		});
		t.diagnostic(name + ' · 解析、默认、细分、再减半 ' + [exact, ...samples].join(' / '));
		const errors = samples.map(v => Math.abs(v - exact));
		assert.ok(errors[1] < errors[0] && errors[2] < 0.51 * errors[1]);
	}
});

test('缓慢充电不能因单步变化量小而提前停止', () => {
	const b = circuit([R('R1', '5V', 'Y', 1e6), C(0.01)]);
	for (const us of [1000, 1e6]) {
		b.until(us);
		near(b.volts(), 5 * -Math.expm1(-us * 1e-6 / (1e6 * 0.01)), 2e-10);
	}
});

test('同一时刻重复求解不会累积电荷或改变后续轨迹', () => {
	const parts = [R('R1', '5V', 'Y', 10), C(1e-6)];
	const once = circuit(parts), repeated = circuit(parts);
	for (const b of [once, repeated]) b.until(10);
	once.settle();
	for (let n = 0; n < 1000; n++) repeated.settle();
	assert.equal(repeated.volts(), once.volts());
	assert.equal(repeated.ma('C1'), once.ma('C1'));
	for (const b of [once, repeated]) b.until(20);
	assert.equal(repeated.volts(), once.volts());
});

test('浮置电容没有对地读数，旁边的分压器仍可求解', () => {
	const b = circuit([R('R1', '5V', 'Y', 1000), R('R2', 'Y', 'GND', 1000),
		part('C1', 'generic.capacitor', { P: 'X', N: 'Z' }, { farads: 1e-6 })]);
	for (const us of [0, 1, 100]) {
		b.until(us);
		near(b.volts(), 2.5, 1e-7);
		assert.equal(b.volts('X'), null);
		assert.equal(b.volts('Z'), null);
		assert.equal(b.ma('C1'), null);
	}
});

test('通用稳压器与引线阻抗联立，覆盖稳压、压差不足、限流和电容启动', () => {
	for (const [lead, load] of [[10, 330], [220, 330], [10, 10]]) {
		const b = circuit([R('RS', '5V', 'IN', lead), R('RL', 'Y', 'GND', load),
			part('U1', 'generic.ldo33', { IN: 'IN', OUT: 'Y', GND: 'GND' }), C(1e-6)]);
		const amps = Math.min(3.3 / (load + 0.1), 4.8 / (lead + load + 0.1), 0.15);
		b.until(5000);
		near(b.volts(), amps * load, 1e-6);
		near(b.volts('IN'), 5 - amps * lead, 1e-6);
		near(b.ma('RS'), b.ma('U1'), 1e-6);
		near(b.ma('U1'), b.ma('RL'), 1e-6);
	}
});

test('运放有限增益、输出电阻和电源轨限制同时参与闭环解', () => {
	const parts = structuredClone(amplifier.parts).filter(p => !['RL', 'LED1'].includes(p.uid));
	for (const rf of [5000, 10000, 30000]) {
		parts.find(p => p.uid === 'RF').ohms = rf;
		const b = circuit(parts);
		const beta = 10000 / (rf + 10000);
		const conductance = 1 / 1000 + 1 / (rf + 10000);
		const loadFactor = 1 + conductance * 10;
		const expected = Math.min(1.65 * 10000 / (loadFactor + beta * 10000), 5 / loadFactor);
		near(b.volts('VOUT'), expected, 1e-6);
		near(b.ma('U1'), expected * conductance * 1000, 1e-5);
	}
});

test('NE555 首次充电与稳定周期分别对照指数解，计入放电管的 7 Ω 电阻', t => {
	const ra = 1e4, rb = 1e4, c = 1e-7;
	const high = (ra + rb) * c * Math.LN2;
	const floor = 5 * 7 / (ra + 7);
	const low = (rb + ra * 7 / (ra + 7)) * c * Math.log((10 / 3 - floor) / (5 / 3 - floor));
	const period = (high + low) * 1e6;
	const cycles = [Infinity, 50].map(max => {
		const b = circuit(timer.parts), edges = [];
		let on = true;
		b.until(6000, max, us => {
			const next = b.volts('OUT') > 2;
			if (next !== on) edges.push(us);
			on = next;
		});
		assert.equal(edges.length, 4);
		near(edges[0], (ra + rb) * c * Math.log(3) * 1e6, 8);
		near(edges[1] - edges[0], low * 1e6, 5);
		near(edges[2] - edges[1], high * 1e6, 7);
		return edges[2] - edges[0];
	});
	t.diagnostic('NE555 周期 (µs) · 解析、默认、细分 ' + [period, ...cycles].join(' / '));
	near(cycles[0], period, period * 0.006);
	near(cycles[1], period, period * 0.001);
});
