import { CircuitError, type RuntimePart } from '../circuit/types.ts';
import { path } from './analog.ts';

export function isConverter(p: RuntimePart) {
	return p.model === 'BUCK' || p.model === 'BOOST';
}

// Check the power train in the same collapsed network used by the short
// detector. Reversed inductors, zero-ohm links and closed contacts are legal.
export function checkConverter(p: RuntimePart, parts: RuntimePart[], root: (net: string) => string) {
	const [, vin, ground, en, fb, sw] = p.nets.map(root);
	const fail = (detail: string): never => {
		throw new CircuitError('power_stage', p.uid, p.ref + ' · ' + p.model + ' · ' + detail);
	};
	const rails = [root('3V3'), root('5V'), root('GND')];
	const buck = p.model === 'BUCK';
	if (ground !== root('GND') || vin === ground || p.nets[1].startsWith('\0')) fail('检查 VIN 电源与 GND 接地');
	if (rails.includes(sw) || sw === vin) fail('SW 与电源或地短路');
	if (en === sw || fb === sw || fb === vin || rails.includes(fb)) fail('检查 EN、FB 分压与 SW 接线');
	const across = (model: string, a: string, b: string) => parts.some(q => q.model === model &&
		((root(q.nets[1]) === a && root(q.nets[2]) === b) || (root(q.nets[2]) === a && root(q.nets[1]) === b)));
	const diode = parts.filter(q => q.model === 'D' && (buck ? root(q.nets[1]) === sw && root(q.nets[2]) === ground : root(q.nets[2]) === sw));
	if (!diode.length) fail(buck ? '续流二极管 A 接 GND，K 接 SW' : '整流二极管 A 接 SW，K 接输出');
	const loads = buck
		? parts.filter(q => q.model === 'L' && q.nets.slice(1).some(n => root(n) === sw))
			.map(q => root(q.nets[root(q.nets[1]) === sw ? 2 : 1]))
		: diode.map(q => root(q.nets[1]));
	if (!loads.length || (!buck && !across('L', vin, sw))) fail(buck ? 'SW 与输出之间缺少电感' : 'VIN 与 SW 之间缺少电感');
	if (loads.some(out => rails.includes(out) || out === sw || out === vin)) fail('输出短路，请使用独立输出网络');
	const outputs = loads.filter(out => across('C', out, ground));
	if (!outputs.length) fail('输出与 GND 之间缺少滤波电容');
	if (!outputs.some(out => fb === out || (across('R', out, fb) && across('R', fb, ground))))
		fail('FB 请接输出或输出与地之间的分压中点');
}

// Generic current-mode pulse skipping. Only the internal switch and bias
// conductance are stamped here. The external L, D, C, feedback and load are
// ordinary independent branches. No voltage source is attached to VOUT.
export class Converter {
	readonly paths;
	private readonly period: number;
	private readonly maxOn: number;
	private readonly part: RuntimePart;
	private start = -Infinity;
	private on = false;
	next = 0;

	constructor(p: RuntimePart, mhz: number) {
		this.part = p;
		this.period = Math.max(2, Math.round(20 * mhz));
		this.maxOn = Math.floor(this.period * 0.8);
		this.paths = [
			path(p, 1, 2, 100000, 'VIN → GND'),
			p.model === 'BUCK' ? path(p, 1, 5, 0.15, 'VIN → SW') : path(p, 5, 2, 0.15, 'SW → GND'),
		];
	}

	stamps() {
		return this.on ? this.paths : [this.paths[0]];
	}

	update(v: ReadonlyMap<string, number>, floating: ReadonlySet<string>, now: number) {
		const { nets, ref, model } = this.part;
		const value = (pin: number) => v.get(nets[pin])! - v.get(nets[2])!;
		for (const pin of [3, 4]) {
			if (floating.has(nets[pin])) throw Error(ref + ' · ' + model + (pin === 3 ? ' EN 悬空，请接使能或下拉' : ' FB 悬空，请检查分压'));
		}
		const before = this.on;
		const enabled = value(1) >= 2.5 && value(3) >= 1.5;
		if (now >= this.start + this.period) {
			this.start = now;
			this.on = enabled && value(4) < 1;
		}
		const sw = this.paths[1];
		// On the first solve of a new pulse the voltages still describe
		// the open switch. Check peak current after the same-tick re-solve.
		if (!enabled || now >= this.start + this.maxOn || (before && (v.get(sw.a)! - v.get(sw.b)!) / sw.r >= 0.15))
			this.on = false;
		this.next = this.start + (this.on ? this.maxOn : this.period);
		return before !== this.on;
	}
}
