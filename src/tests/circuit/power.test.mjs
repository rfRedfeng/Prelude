import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEnvironment, installPassives } from '../../core/api/index.ts';
import { assembleCircuit } from '../../core/circuit/index.ts';
import { Network } from '../../core/solver/network.ts';
import { verify } from '../../verification/index.mjs';
import assets from '../../examples/headless/analog.assets.json' with { type: 'json' };

const read = name => JSON.parse(readFileSync(new URL('../../' + name + '.json', import.meta.url)));
const circuit = id => read('core/circuit/examples/' + id);
const models = createEnvironment();
installPassives(models);
const near = (a, b, delta) => assert.ok(Math.abs(a - b) < delta, `${a} vs ${b}`);
function setup(data) {
	const { board, electrical } = assembleCircuit(data, models);
	const solver = new Network(board, electrical, 100);
	solver.drive([], new Set(), 0);
	let now = 0;
	return { solver, electrical, advance(us) {
		while (now < us * 100) {
			assert.ok(solver.next > now);
			now = Math.min(solver.next, us * 100);
			solver.advance(now);
		}
	} };
}

for (const id of ['buck', 'boost', 'opamp']) {
	test(id + ' · 统一验收接口读取真实支路、反馈与负载', async () => {
		const result = await verify({ circuit: circuit(id), assets, case: read('examples/verification/' + id + '.case') });
		assert.equal(result.status, 'pass', JSON.stringify(result.error ?? result.firstDifference));
	});
	test(id + ' · 更换位号后端子电流守恒，供电、输出、电感与仪表共用同一解', () => {
		const data = circuit(id);
		for (const p of data.parts) p.ref += '9';
		const { solver, advance } = setup(data);
		for (const at of [10, 19, 2300]) {
			advance(at);
			const pins = new Map();
			solver.terminalCurrents((uid, n, ma) => {
				const p = data.parts.find(item => item.uid === uid);
				const net = Object.values(p.terminals)[n - 1];
				pins.set(net, (pins.get(net) ?? 0) + ma);
			});
			for (const [net, ma] of pins)
				if (!['GND', '3V3', '5V'].includes(net)) near(ma, 0, 0.001);
			const rows = solver.measurements();
			near(rows.find(p => p.uid === 'LED1').ma, solver.currents().get('LED1'), 1e-7);
			assert.ok(rows.some(p => p.uid === 'U1' && p.ref === 'U19'));
		}
	});
}

for (const id of ['buck', 'boost']) {
	test(id + ' · 缺少储能元件、续流路径、反馈、使能或输出短接时拒绝启动', () => {
		for (const uid of ['D1','C1','L1','RG','RE']) {
			const data = circuit(id);
			data.parts = data.parts.filter(p => p.uid !== uid);
			assert.throws(() => setup(data), /电感|电容|二极管|FB|EN|悬空/);
		}
		const short = circuit(id);
		short.parts[0].terminals.SW = 'GND';
		assert.throws(() => setup(short), /短路/);
	});
}

test('运放跟随器可吸收上拉电流，负反馈直接接到输出', () => {
	const data = circuit('opamp');
	data.parts = data.parts.filter(p => !['RF','RG','RL','LED1'].includes(p.uid));
	data.parts[0].terminals.INN = 'VOUT';
	data.parts.find(p => p.uid === 'R1').terminals.N = '5V';
	const { solver } = setup(data);
	near(solver.v.get('VOUT'), 1.65, 0.001);
	near(solver.measurements().find(p => p.path === 'OUT → GND').ma, 3.35, 0.01);
});
