import type { RuntimePart } from '../circuit/types.ts';
import { path, type Path } from '../devices/analog.ts';
import { adjustable, isSource, powerSettings, regulatorSpec, type Load, type Supply } from '../devices/power.ts';

type Voltages = ReadonlyMap<string, number>;
const open = 1e9;
const volts = (v: Voltages, p: RuntimePart, k: number) => v.get(p.nets[k]) ?? 0;
export type Control = { out: string; plus: string; minus: string; scale: number };
const current = (v: Voltages, b: Path) => ((v.get(b.a) ?? 0) - (v.get(b.b) ?? 0) - b.drop) / b.r;

// Each source and load owns a private copy. A sweep never changes the
// diagram, the next run, another instance, or even the caller's CircuitIR.
export class PowerStage {
	readonly sources;
	readonly loads;
	readonly regulators;
	private readonly thermal;
	readonly gates;
	readonly active: boolean;
	// Intersect each Newton step with the first change of operating region.
	// Without this a finite input and an empty output capacitor can alternate
	// between cutoff and current limit, missing the dropout region entirely.
	step(v: Voltages, trial: Map<string, number>) {
		let t = 1;
		const boundary = (a: number, b: number) => {
			if ((a < 0) !== (b < 0) && Math.abs(a) > 1e-8 && Math.abs(b) > 1e-8)
				t = Math.min(t, (Math.abs(a) + 1e-8) / Math.abs(b - a));
		};
		for (const item of this.sources) {
			if (!item.on || item.tripped) continue;
			const a = volts(v, item.p, 1), b = volts(trial, item.p, 1);
			const knee = this.emf(item) - item.s.ohms * item.s.limitMa / 1000;
			boundary(a - knee, b - knee);
			if (!item.s.allowReverse) boundary(a - this.emf(item), b - this.emf(item));
		}
		for (const { p, spec, hot, slope, knee, resistance } of this.regulators) {
			const a = volts(v, p, spec.input), b = volts(trial, p, spec.input);
			if (spec.iq) boundary(a - 1, b - 1);
			if (hot) continue;
			const x = volts(v, p, spec.output), y = volts(trial, p, spec.output);
			const i = (a - x - knee) / slope, j = (b - y - knee) / slope;
			const r = (spec.volts - x) / resistance, s = (spec.volts - y) / resistance;
			boundary(i, j);
			boundary(i - spec.limit, j - spec.limit);
			boundary(r, s);
			boundary(r - spec.limit, s - spec.limit);
			boundary(i - r, j - s);
		}
		for (const { p, on } of this.loads) {
			if (on) boundary(volts(v, p, 1) - 0.25, volts(trial, p, 1) - 0.25);
		}
		if (t < 1) for (const [key, value] of trial) trial.set(key, v.get(key)! + t * (value - v.get(key)!));
	}
	private tick = 0;
	private mhz: number;
	constructor(parts: RuntimePart[], mhz: number) {
		this.mhz = mhz;
		this.sources = parts.filter(isSource).map(p => ({ p, s: { ...p.power } as Supply, on: false, start: 0, tripped: false }));
		this.loads = parts.filter(p => p.model === 'ELOAD').map(p => ({ p, s: { ...p.power } as Load, on: false }));
		this.regulators = parts.filter(p => p.model === 'LDO').map(p => {
			const spec = regulatorSpec(p.profile);
			const generic = spec.id === 'generic.ldo33';
			const slope = spec.id.startsWith('ams.') ? 0.375 : 0.1;
			// Generic dropout is the zero-load intercept. Named models
			// instead specify the dropout at 800 mA.
			const knee = generic ? spec.dropout : spec.dropout - slope * 0.8;
			return { p, spec, generic, slope, knee, resistance: generic ? 0.1 : 0.05, temp: 25, hot: false, watts: 0 };
		});
		this.thermal = this.regulators.filter(r => !r.generic);
		this.gates = parts.filter(p => p.model === 'HIGH');
		this.active = !!(this.regulators.length || this.gates.length || parts.some(adjustable));
	}
	set(uid: string, name: string, value: number) {
		const stage = [...this.sources, ...this.loads].find(x => x.p.uid === uid);
		if (!stage || !Object.hasOwn(stage.s, name) || typeof value !== 'number')
			throw Error('请选择电源参数或负载设定值');
		stage.s = powerSettings(stage.p.profile, { ...stage.s, [name]: value });
	}
	drive(closed: Set<string>, now: number) {
		for (const item of this.sources) {
			const on = closed.has(item.p.uid);
			if (on !== item.on) { item.start = now; item.on = on; item.tripped = false; }
		}
		for (const item of this.loads) item.on = closed.has(item.p.uid);
	}
	private emf(source: typeof this.sources[number]) {
		const { s, start } = source;
		const us = (this.tick - start) / this.mhz;
		const ramp = s.riseUs ? Math.min(1, us / s.riseUs) : 1;
		return ramp * (s.volts + s.rippleMv / 1000 * Math.sin(us * Math.PI / 500));
	}
	get next() {
		let dt = Infinity;
		for (const item of this.sources) {
			if (!item.on || item.tripped) continue;
			if (item.s.precision) dt = Math.min(dt, this.mhz / 4);
			if (item.s.rippleMv) dt = Math.min(dt, 20 * this.mhz);
			const left = Math.round(item.s.riseUs * this.mhz) - (this.tick - item.start);
			if (left > 0) dt = Math.min(dt, left, item.s.riseUs * this.mhz / 64);
		}
		if (this.thermal.length) dt = Math.min(dt, this.mhz * 1000);
		return this.tick + Math.max(1, Math.floor(dt));
	}
	advance(now: number) {
		const dt = (now - this.tick) / (this.mhz * 1e6);
		this.tick = now;
		for (const c of this.thermal) {
			// Lumped board + package estimate. Assumed ambient 25 °C,
			// Rth 80 K/W, time constant 10 s and 25 K hysteresis.
			c.temp += (25 + 80 * c.watts - c.temp) * -Math.expm1(-dt / 10);
			c.hot = c.temp >= (c.hot ? 140 : 165);
		}
	}
	// Linearize a single operating region. Only commit protection and heat
	// after convergence. Regulators and loads draw from actual upstream nets.
	stamp(v: Voltages, paths: Path[], controls: Control[], first: boolean, fixed: Voltages) {
		for (const item of this.sources) {
			if (!item.on || item.tripped) continue;
			const { p, s } = item;
			const target = this.emf(item);
			const delta = target - volts(v, p, 1);
			const limited = !first && delta > s.limitMa / 1000 * s.ohms + 1e-9;
			const r = limited || !s.allowReverse && !first && delta < -1e-8 ? open : s.ohms;
			paths.push(path(p, 1, 2, r, 'VBUS → GND', limited ? open * s.limitMa / 1000 : target));
		}
		for (const { p, s, on } of this.loads) {
			if (!on) continue;
			const voltage = volts(v, p, 1);
			const requested = s.mode === 'CC' ? s.value / 1000 : s.mode === 'CP' ? s.value / Math.max(0.25, voltage) : voltage / s.value;
			const limit = Math.min(5, Math.max(0, requested));
			const r = s.mode === 'CR' && requested <= 5 ? s.value : voltage < 0.25 ? 0.25 / Math.max(1e-10, limit) : open;
			paths.push(path(p, 1, 2, voltage < 0 ? open : r, 'P → GND', r === open ? -limit * open : 0));
		}
		for (const { p, spec, hot, slope, knee, resistance } of this.regulators) {
			const { input: i, output: o, ground: g, volts: set, iq, limit } = spec;
			const vin = volts(v, p, i), out = volts(v, p, o);
			if (iq) paths.push(path(p, i, g, vin < 1 ? 1 / iq : open, 'IN → GND', vin < 1 ? 0 : -iq * open));
			if (hot) continue;
			// Approximate the dropout knee with two straight lines. The AMS
			// line reaches 1.1 V at 800 mA, with less headroom at light load.
			const pass = (vin - knee - out) / slope;
			const reg = (set - out) / resistance;
			const ma = Math.min(pass, reg);
			if (ma < -1e-8) continue;
			if (!first && ma > limit) paths.push(path(p, i, o, open, 'IN → OUT', -limit * open));
			else if (pass <= reg) paths.push(path(p, i, o, slope, 'IN → OUT', knee));
			else {
				// I = (Vset - Vout) / R. Cancel the Vin term on both ends
				// of the series branch so that KCL holds even with a weak input.
				paths.push(path(p, i, o, resistance, 'IN → OUT', -set));
				const [a,b,ground] = [p.nets[i], p.nets[o], p.nets[g]];
				// An ideal source has no unknown voltage row. Its
				// current is still read back from the corrected branch.
				if (!fixed.has(a)) controls.push({ out: a, plus: a, minus: ground, scale: 1 / resistance });
				controls.push({ out: b, plus: ground, minus: a, scale: 1 / resistance });
			}
		}
		for (const p of this.gates) {
			if (volts(v, p, 3) >= 2) paths.push(path(p, 1, 4, 0.1, 'VIN → SW'));
		}
	}
	finish(v: Voltages, paths: Path[]) {
		for (const item of this.sources) {
			if (!item.on || item.tripped || !item.s.trip) continue;
			if ((this.emf(item) - volts(v, item.p, 1)) > item.s.ohms * item.s.limitMa / 1000 + 1e-7) {
				item.tripped = true;
				return false;
			}
		}
		for (const c of this.regulators) {
			c.watts = 0;
			for (const b of paths) if (b.part === c.p) {
				if (b.to === c.spec.output && b.drop === -c.spec.volts) b.drop += volts(v, c.p, c.spec.input);
				if (!c.generic) c.watts += Math.max(0, (v.get(b.a)! - v.get(b.b)!) * current(v, b));
			}
		}
		return true;
	}
}
