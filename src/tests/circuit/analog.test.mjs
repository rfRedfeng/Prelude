import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssembler, createEnvironment, installPassives } from '../../core/api/index.ts';
import { verify } from '../../verification/index.mjs';
import switchCircuit from '../../core/circuit/examples/ldo-switch.json' with { type: 'json' };
import switchCase from '../../examples/verification/ldo-switch.case.json' with { type: 'json' };
import analogAssets from '../../examples/headless/analog.assets.json' with { type: 'json' };
import timerCircuit from '../../core/circuit/examples/ne555.json' with { type: 'json' };
import { Network } from '../../core/solver/network.ts';
import { resolveSupplyTopology } from '../../core/circuit/topology.ts';

const part = (uid, model, nets, values = {}) => ({ uid, ref: uid, model, nets: ['', ...nets], ...values });
const R = (ref, a, b, ohms) => part(ref, 'R', [a,b], { ohms });
const C = (a, b, farads) => part('C1', 'C', [a,b], { farads });
const L = (a, b, henries) => part('L1', 'L', [a,b], { henries });
const timer = (trigger = 'timing', reset = '5V', vcc = '5V', discharge = 'dis') =>
	part('U1', 'NE555', ['GND', trigger, 'out', reset, 'control', 'timing', discharge, vcc]);
function setup(parts) {
	const of = model => parts.filter(p => p.model === model);
	const board = { parts, leds: of('LED'), sensors: [], switches: of('SW'), resistors: of('R'), controllers: [] };
	const n = new Network(board, { vdd: 3.3, resistance: new Map() }, 100);
	let now = 0;
	function drive(...pins) { n.drive(pins, new Set(), now); }
	function until(us, onStep = () => {}) {
		let count = 0;
		while (now < us * 100) {
			assert.ok(++count < 200000, '未收敛');
			now = Math.min(us * 100, n.next);
			n.advance(now);
			onStep(now / 100);
		}
	}
	const ma = ref => n.measurements().find(r => r.uid === ref)?.ma;
	return { n, board, drive, until, ma };
}
function near(actual, expected, eps) {
	assert.ok(Math.abs(actual - expected) < eps, [actual,expected,eps].join(' / '));
}
const pad = (a, b) => ({ a, b, r: 1, drop: 0 });

test('RC 充放电电流反向，同刻重新求解保留电荷', () => {
	const { n, drive, until, ma } = setup([R('r','io','x',999), C('x','GND',1e-6)]);
	drive(pad('io','GND'));
	drive(pad('io','3V3'));
	assert.ok(ma('C1') > 3.2);
	until(1000);
	near(n.v.get('x'), 3.3 * (1 - 1 / Math.E), 0.03);
	drive(pad('io','GND'));
	assert.ok(ma('C1') < -2);
	until(2000);
	near(n.v.get('x'), 3.3 * (1 - 1 / Math.E) / Math.E, 0.03);
});

test('RL 上升时间、同刻保持、断开续流和断路提示', () => {
	for (const diode of [true, false]) {
		const { drive, until, ma } = setup([L('io','x',0.01), R('r','x','GND',99),
			...(diode ? [part('D1','D',['io','GND'])] : [])]);
		drive(pad('io','3V3'));
		assert.equal(ma('L1'),0);
		until(100);
		near(ma('L1'), 33 * (1 - 1 / Math.E), 0.04);
		const held = ma('L1');
		if (!diode) { assert.throws(() => drive(), /续流/); continue; }
		drive();
		assert.equal(ma('L1'), held);
		near(ma('D1'),held,0.001);
		until(500);
		near(ma('L1'),0,0.001);
	}
});

test('NE555 无稳态由实际两电阻和定时电容决定周期，输出驱动 LED', () => {
	for (const rb of [10000, 22000]) {
		const { n, drive, until } = setup([timer(), R('ra','5V','dis',10000), R('rb','dis','timing',rb),
			C('timing','GND',1e-7), R('rs','out','lamp',330),part('led','LED',['GND','lamp'])]);
		drive();
		assert.ok(n.currents().get('led') > 4);
		let high = true;
		const edges = [];
		until(13000, t => {
			const active = n.v.get('out') > 2;
			if (active !== high) { high = active; edges.push(t); }
		});
		assert.ok(edges.length >= 5);
		near(edges[1] - edges[0], Math.LN2 * rb * 0.1, 20);
		near(edges[2] - edges[1], Math.LN2 * (rb + 10000) * 0.1, 25);
	}
});
test('NE555 单稳态低触发、复位优先、不能用 3V3 供电', () => {
	const { n, drive, until } = setup([timer('trigger','reset','5V','timing'),R('r','5V','timing',10000),C('timing','GND',1e-7)]);
	const set = (t,r) => drive(pad('trigger',t),pad('reset',r));
	set('5V','5V');
	assert.ok(n.v.get('out') < 0.1);
	set('GND','5V');
	until(10);
	set('5V','5V');
	until(1080);
	assert.ok(n.v.get('out') > 3);
	until(1120);
	assert.ok(n.v.get('out') < 0.1);
	set('GND','GND');
	assert.ok(n.v.get('out') < 0.1);
	assert.throws(() => setup([timer('GND','5V','3V3')]).drive(), /5V/);
});
test('通用 LDO 稳压、压差、过载限流及输入电流', () => {
	for (const [input, r, output] of [['5V',330,3.3],['3V3',330,3.1],['5V',10,1.5]]) {
		const { drive, ma, n } = setup([part('U1','LDO',[input,'GND','regulated']),R('r','regulated','GND',r)]);
		drive();
		near(n.v.get('regulated'),output,0.003);
		near(ma('U1'),output * 1000 / r,0.01);
	}
});
test('跳线和触点不允许跨接 5V、3V3、GND', () => {
	const { board } = setup([R('J1','+5V','bus',0),part('SW1','SW',['bus','bus','+3V3','3V3'])]);
	resolveSupplyTopology(board,new Set());
	assert.throws(() => resolveSupplyTopology(board,new Set(['SW1'])), /SW1.*5V.*3V3.*短路/);
});

test('N-MOS 低侧驱动真实 RL 负载，PWM 关断经二极管回到电源', () => {
	const { n, drive, until, ma } = setup([
		part('Q1','NMOS',['gate','GND','sw']), R('rg','gate','GND',10000),
		L('5V','coil',0.01), R('load','coil','sw',99.9), part('D1','D',['5V','sw']),
	]);
	drive();
	assert.equal(ma('Q1'),null);
	drive(pad('gate','3V3'));
	until(200);
	near(ma('L1'),50 * (1 - Math.exp(-2)),0.05);
	near(ma('Q1'),ma('L1'),0.001);
	drive();
	assert.ok(n.v.get('sw') > 5.7);
	near(ma('D1'),ma('L1'),0.001);
	assert.equal(ma('Q1'),0);
	until(600);
	near(ma('L1'),0,0.001);
	assert.throws(() => setup([part('Q1','NMOS',['open','GND','sw'])]).drive(), /栅极悬空/);
});

test('纯电路装配器无需镜像，定时器探头在输出翻转后仍保持相同顺序', async t => {
	const models = createEnvironment();
	installPassives(models);
	const session = await createAssembler({ models }).createSession({
		circuit: timerCircuit, firmware: [], asset: () => assert.fail('不应读取固件资源'),
	});
	t.after(session.stop);
	let paths;
	for (const [us, on] of [[1000, true], [2300, false], [3100, true]]) {
		session.advanceTo(us);
		const { currentsMA, controllers, branches } = session.observe();
		assert.deepEqual(controllers, {});
		assert.equal(currentsMA.D1 > 4, on);
		const current = branches.map(b => b.uid + '/' + b.path);
		paths ??= current;
		assert.deepEqual(current, paths);
		const out = branches.find(b => b.path === 'OUT → GND');
		assert.equal(out.drop > 2, on);
		assert.equal(branches.find(b => b.path === 'DISCH → GND').ma > 0, !on);
	}
});

test('无主控的 RC 上电从零电荷开始，LDO 的输出电容按限流值充电', () => {
	for (const ldo of [false, true]) {
		const { board, drive, until, n } = setup([C('x','GND',1e-6),ldo
			? part('U1','LDO',['5V','GND','x']) : R('r','3V3','x',1000)]);
		board.analog = true;
		drive();
		near(n.v.get('x'), 0, 0.0001);
		if (ldo) {
			until(10);
			near(n.v.get('x'), 1.5, 0.01);
			until(100);
			near(n.v.get('x'), 3.3, 0.01);
		} else {
			until(1000);
			near(n.v.get('x'), 3.3 * (1 - 1 / Math.E), 0.03);
		}
	}
});

test('合闸前检查 5V 进入主控、NMOS 漏极短路和 NE555 放电短路', () => {
	const sw = part('SW1','SW',['bus','bus','5V','5V']);
	for (const p of [part('Q1','NMOS',['gate','GND','bus']), timer('timing','5V','5V','bus'), part('MCU','CPU',['bus'])]) {
		const { board } = setup([p, sw]);
		if (p.model === 'CPU') board.controllers.push({ part:p });
		resolveSupplyTopology(board, new Set());
		assert.throws(() => resolveSupplyTopology(board, new Set(['SW1'])), /短路|5V/);
	}
});

test('LDO 经电容稳压后驱动感性负载，开关切换和过载恢复均收敛', async () => {
	const result = await verify({ circuit: switchCircuit, assets: analogAssets, case: switchCase });
	assert.equal(result.status, 'pass', JSON.stringify(result.error ?? result.firstDifference));
	assert.equal(result.steps.length, 7);
});
