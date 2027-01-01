import { canonicalNet } from '../../core/circuit/topology.ts';
import { ownedRails } from '../../core/devices/power.ts';
import type { Branch } from '../../core/solver/solver.ts';
import { floatingNodes, voltages } from '../../sensor-sdk/nodal.mjs';
import type { Part } from './board.ts';
import type { Simulation } from './session.ts';

export interface Thevenin {
	ok: boolean;
	note: string;
	from: string;
	to: string;
	refs: string[];
	voc: number | null;
	ohms: number | null;
	rLoad: number | null;
	predictedV: number | null;
	predictedMa: number | null;
	actualV: number | null;
	actualMa: number | null;
}

const usable = (net: string) => !!net && !net.startsWith('\0');
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

// Loads are identified by instance, never by a mutable designator. A symbol
// bound in reverse reports both the prediction and the sample from pad 1 to 2.
function port(p: Part) {
	const reverse = p.physical?.['1'] === '2' && p.physical['2'] === '1';
	return { uid: p.uid, ref: p.ref, from: p.nets[reverse ? 2 : 1], to: p.nets[reverse ? 1 : 2] };
}

export function theveninLoads(sim: Simulation) {
	return sim.board.parts.filter(p => p.model === 'R' && p.ohms !== 0 &&
		usable(p.nets[1]) && usable(p.nets[2]) && p.nets[1] !== p.nets[2]).map(port);
}

export function thevenin(sim: Simulation, load: string): Thevenin {
	const { parts, omitted } = sim.board;
	const target = parts.find(p => p.uid === load && p.model === 'R');
	const { from, to } = target ? port(target) : { from: '', to: '' };
	const fail = (note: string): Thevenin => ({
		ok: false, note, from, to, refs: [], voc: null, ohms: null, rLoad: null,
		predictedV: null, predictedMa: null, actualV: null, actualMa: null,
	});
	if (!target || !usable(from) || !usable(to) || from === to)
		return fail('请选择跨接两个不同网络的负载电阻。');
	if (omitted?.length) return fail('图中有未建模器件，无法确认端口范围，请先检查器件映射。');
	const readings = new Map(sim.state.loads.map(r => [r.uid, r]));
	const measured = readings.get(load);
	if (!measured || !finite(measured.r) || measured.r <= 0)
		return fail('需要正阻值负载及当前运行的有效采样。');
	const rLoad = measured.r;
	const owned = ownedRails(parts);
	const fixed = new Map<string, number>();
	const attached = new Map<string, Part[]>();
	for (const p of parts) {
		if (p === target || p.model === 'NET') continue;
		for (const net of p.nets.slice(1)) {
			if (!usable(net)) continue;
			if (!attached.has(net)) attached.set(net, []);
			attached.get(net)!.push(p);
		}
	}

	// Open only the selected branch. Stop at ideal voltage boundaries: loads
	// elsewhere that share only a rail or GND cannot affect this port.
	const nodes = new Set([from, to]);
	const refs = new Set<string>();
	const branches: Branch[] = [];
	let scale = 1;
	for (const net of nodes) {
		const name = canonicalNet(net);
		if (name === 'GND') fixed.set(net, 0);
		else if (!owned.has(name) && !owned.has(net)) {
			if (name === '3V3') fixed.set(net, sim.electrical?.vdd ?? 3.3);
			if (name === '5V') fixed.set(net, 5);
		}
		if (fixed.has(net)) continue;
		for (const p of attached.get(net) ?? []) {
			if (refs.has(p.uid)) continue;
			if (p.model !== 'R')
				return fail(p.ref + ' 接入端口网络。当前仅支持固定直流电源和线性电阻，请检查开关、电源入口或动态器件。');
			const [, a, b] = p.nets;
			if (!usable(a) || !usable(b)) return fail(p.ref + ' 存在悬空引脚，请检查接线。');
			if (a === b) continue;
			const sample = readings.get(p.uid);
			if (!sample || !finite(sample.r) || sample.r < 0 || !finite(sample.drop) || !finite(sample.ma))
				return fail(p.ref + ' 缺少有效电阻读数，请检查接线并等待下一次采样。');
			// Match the transient solver's finite 1 mΩ jumper.
			const r = sample.r || 0.001;
			branches.push({ a, b, r, drop: 0 });
			scale = Math.max(scale, r);
			refs.add(p.uid);
			nodes.add(a);
			nodes.add(b);
		}
	}
	if (floatingNodes(fixed, nodes, branches).size)
		return fail('移除负载后端口悬空，无法确定开路电压和内阻。');
	if (!finite(measured.drop) || !finite(measured.ma))
		return fail('负载电压或电流未测得，请等待有效采样。');

	try {
		// Only stamp private copies. Scaling all resistors together makes the
		// solver's tiny numerical shunt negligible even for high impedances.
		for (const branch of branches) branch.r /= scale;
		const open = voltages(fixed, nodes, branches);
		const voc = open.get(from)! - open.get(to)!;
		// With all independent voltage sources set to zero, inject a virtual
		// 1 A from the negative terminal into the positive one. Undo scaling.
		const zero = new Map([...fixed.keys()].map(net => [net, 0]));
		const test = voltages(zero, nodes, branches, [{ a: to, b: from, amps: 1 }]);
		const ohms = (test.get(from)! - test.get(to)!) * scale;
		const predictedMa = 1000 * voc / (ohms + rLoad);
		const predictedV = predictedMa * rLoad / 1000;
		if (![voc, ohms, predictedV, predictedMa].every(finite) || ohms < 0)
			return fail('端口数值超出求解范围，请检查电阻和供电。');
		const sign = target.nets[1] === from ? 1 : -1;
		return {
			ok: true, note: '只在计算副本中断开负载、将固定电压源置零求内阻，再接回负载预测。0 Ω 跳线按 1 mΩ 建模。',
			from, to, refs: [...refs], voc, ohms, rLoad, predictedV, predictedMa,
			actualV: sign * measured.drop, actualMa: sign * measured.ma,
		};
	}
	catch (err) {
		return fail('端口求解失败。' + (err instanceof Error ? err.message : '请检查网络规模和连接。'));
	}
}
