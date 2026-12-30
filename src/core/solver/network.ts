import type { RuntimeCircuit, RuntimePart, Electrical } from '../circuit/types.ts';
import type { Branch, BranchReading, CircuitSolver } from './solver.ts';
import { floatingNodes, voltages } from '../../sensor-sdk/nodal.mjs';

const GND = 'GND';
const VCC = '3V3';
const route = (a: string, b: string, r: number, drop = 0): Branch => ({ a, b, r, drop });
const delta = (v: Map<string, number>, b: Branch) => v.get(b.a)! - v.get(b.b)!;
const amps = (v: Map<string, number>, b: Branch) => (delta(v, b) - b.drop) / b.r;
const contactOhms = 0.05;

// An open MCU/sensor pad has no external branch. Keep the original terminal
// identity on the part, and keep every passive terminal in both DC and transient
// solves: a disconnected end of a resistor can still have a potential.
export function nodesOf(board: Pick<RuntimeCircuit, 'parts' | 'controllers' | 'sensors'>) {
	const chips = new Set([...(board.controllers ?? []).map(c => c.part), ...board.sensors]);
	const nodes = new Set<string>();
	for (const part of board.parts) {
		const chip = chips.has(part);
		for (const net of part.nets.slice(1))
			if (!chip || !net.startsWith('\0')) nodes.add(net);
	}
	return nodes;
}

// Piecewise-linear nodal model. Finite switch and jumper resistances retain
// both terminals for probing. Charge is committed only on positive time steps.
export class Network implements CircuitSolver {
	private board: RuntimeCircuit;
	private mhz: number;
	private settings: Electrical;
	private fixed;
	private nodes: Set<string>;
	private caps;
	private capacitive: Branch[] = [];
	private leds;
	private transistors;
	private branches: Branch[] = [];
	private closed = new Set<string>();
	private time = 0;
	private stride = 1;
	private previous = new Map<string, boolean>();
	readonly floating = new Set<string>();
	v = new Map<string, number>();
	next = Infinity;

	constructor(board: RuntimeCircuit, settings: Electrical, mhz = 160) {
		this.mhz = mhz;
		this.board = board;
		this.settings = settings;
		this.fixed = new Map([[VCC, settings.vdd], ['+3V3', settings.vdd], ['3.3V', settings.vdd], ['+3.3V', settings.vdd], [GND, 0]]);
		// Stable ordering keeps captures independent of controller input order.
		this.nodes = new Set([...nodesOf(board)].sort());
		this.caps = board.parts.filter(p => p.farads).map(p => ({ ...route(p.nets[1], p.nets[2], 1), part: p, farads: p.farads! }));
		this.leds = board.leds.map(p => route(p.nets[2], p.nets[1], 10, 2));
		this.transistors = board.parts.filter(p => p.model === 'NPN').map(part => ({
			part,
			beta: part.beta!,
			base: route(part.nets[1], part.nets[2], 100, 0.7),
			collector: route(part.nets[3], part.nets[2], 1, 0.2),
		}));
	}

	// The solver's small diagonal is purely numerical. A floating island
	// has no measurable potential relative to a ground clip. A charged
	// capacitor, on the other hand, does hold a voltage across its ends.
	private reference(parts: Branch[]) {
		const floating = floatingNodes(this.fixed, this.nodes, parts, this.floating);
		for (const n of floating)
			this.previous.delete(n);
	}

	drive(drives: Branch[], closed: Set<string>, now: number) {
		const parts = [...drives];
		if (this.board.switches.length)
			this.closed = new Set(closed);
		for (const p of this.board.resistors)
			parts.push(route(p.nets[1], p.nets[2], this.settings.resistance.get(p.uid) ?? (p.ohms || 0.001)));
		for (const sw of this.board.switches) {
			const n = sw.nets;
			parts.push(route(n[1], n[2], 0.001), route(n[3], n[4], 0.001));
			if (closed.has(sw.uid))
				parts.push(route(n[1], n[3], contactOhms));
		}
		this.branches = parts;
		this.stride = 1;
		this.time = now;
		if (!this.caps.length) {
			this.v = this.solve(parts);
			return;
		}
		if (this.v.size === 0)
			this.v = this.solve(parts); // DC operating point before firmware boot
		this.capacitive = this.caps.map(c => route(c.a, c.b, 1e-7, delta(this.v, c)));
		this.v = this.solve(parts.concat(this.capacitive));
		this.next = now + 1;
	}

	advance(now: number) {
		if (now <= this.time || this.next === Infinity)
			return;
		const dt = now - this.time;
		const transient = this.caps.map(c => route(c.a, c.b, dt / (this.mhz * 1e6 * c.farads), delta(this.v, c)));
		const v = this.solve(this.branches.concat(transient));
		this.capacitive = transient;
		const change = Math.max(...this.caps.map(c => Math.abs(delta(v, c) - delta(this.v, c))));
		this.time = now;
		this.v = v;
		this.stride = change > 0.08 ? Math.max(1, this.stride >> 1) : change < 0.025 ? Math.min(65536, this.stride * 2) : this.stride;
		this.next = change < 1e-7 && dt >= 1024 ? Infinity : now + this.stride;
	}

	private solve(parts: Branch[]) {
		let v = voltages(this.fixed, this.nodes, parts);
		if (!this.leds.length && !this.transistors.length) {
			this.reference(parts);
			return v;
		}
		// Ideal NPN common emitter. IB through BE, IC limited by beta
		// and collector compliance, VCEsat = 0.2 V. No stored charge.
		const currentLimited = new Set<Branch>();
		for (let round = 0; round < 24; round++) {
			const active = this.leds.filter(d => delta(v, d) > d.drop);
			const sources = [];
			for (const { base, collector, beta } of this.transistors) {
				const wasLimited = currentLimited.delete(collector);
				const ib = amps(v, base);
				if (ib <= 0)
					continue;
				active.push(base);
				const ic = amps(v, collector);
				// A trial current sink can undershoot saturation. Try a
				// saturated branch once, but never drive a grounded collector
				// *out* of the transistor through the 0.2 V intercept.
				if (ic <= 0 && !wasLimited)
					continue;
				if (ic <= beta * ib) {
					active.push(collector);
				}
				else {
					currentLimited.add(collector);
					sources.push({ a: collector.a, b: collector.b, amps: beta * ib });
				}
			}
			const physical = parts.concat(active);
			const result = voltages(this.fixed, this.nodes, physical, sources);
			if ([...result].every(([n, value]) => Math.abs(value - v.get(n)!) < 1e-7)) {
				this.reference(physical);
				return result;
			}
			v = result;
		}
		throw new Error('非线性支路未收敛，请检查 LED 和三极管偏置');
	}

	currents() {
		return new Map(this.board.leds.map((p, i) => [p.uid, Math.max(0, amps(this.v, this.leds[i])) * 1000]));
	}

	voltage(a: string, b: string) {
		const va = this.v.get(a);
		const vb = this.v.get(b);
		return va === undefined || vb === undefined || this.floating.has(a) || this.floating.has(b) ? null : va - vb;
	}

	// A host can label measurements with its own mapping of model terminals.
	protected terminal(_part: RuntimePart, pin: string) { return pin; }

	// Read only when requested. The companion is the one used at the last
	// successful solve, including the instantaneous hold at a pad edge.
	measurements(selected?: ReadonlySet<string>) {
		const readings: BranchReading[] = [];
		if (!this.v.size)
			return readings;
		const add = ({ uid, ref }: { uid: string; ref: string }, path: string, b: Branch, current: number) => {
			if (selected && !selected.has(uid))
				return;
			const drop = this.voltage(b.a, b.b);
			readings.push({ uid, ref, path, drop, ma: drop === null ? null : current * 1000 });
		};
		for (const [i, led] of this.leds.entries())
			add(this.board.leds[i], 'A → K', led, Math.max(0, amps(this.v, led)));
		for (const [i, b] of this.capacitive.entries()) {
			const { part } = this.caps[i];
			add(part, `${this.terminal(part, '1')} → ${this.terminal(part, '2')}`, b, amps(this.v, b));
		}
		for (const { part, base, collector, beta } of this.transistors) {
			const ib = Math.max(0, amps(this.v, base));
			add(part, 'B → E', base, ib);
			add(part, 'C → E', collector, Math.min(ib * beta, Math.max(0, amps(this.v, collector))));
		}
		for (const part of this.board.switches) {
			const b = route(part.nets[1], part.nets[3], contactOhms);
			add(part, `${this.terminal(part, '1')} → ${this.terminal(part, '3')}`, b, this.closed.has(part.uid) ? amps(this.v, b) : 0);
		}
		return readings;
	}

	digital(net: string) {
		if (this.floating.has(net))
			return false;
		const value = this.v.get(net)! / this.settings.vdd;
		const high = value >= 0.75 || (value > 0.25 && !!this.previous.get(net));
		this.previous.set(net, high);
		return high;
	}
}
