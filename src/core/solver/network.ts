import { ownedRails } from '../devices/power.ts';
import { PowerStage, type Control } from './power-stage.ts';
import { Converter, isConverter } from '../devices/converter.ts';
import { OpAmp, solveAmplifiers } from '../devices/opamp.ts';
import type { RuntimeCircuit, RuntimePart, Electrical } from '../circuit/types.ts';
import { path, Timer555, type Path } from '../devices/analog.ts';
import type { Branch, BranchReading, CircuitSolver, TerminalCurrent } from './solver.ts';
import { floatingNodes, voltages } from '../../sensor-sdk/nodal.mjs';

const GND = 'GND';
const VCC = '3V3';
const route = (a: string, b: string, r: number, drop = 0): Branch => ({ a, b, r, drop });
const delta = (v: Map<string, number>, b: Branch) => v.get(b.a)! - v.get(b.b)!;
const amps = (v: Map<string, number>, b: Branch) => (delta(v, b) - b.drop) / b.r;
const contactOhms = 0.05;
const maxStride = 65536;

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
	private fixed: Map<string, number>;
	readonly dynamicVdd: boolean;
	private nodes: Set<string>;
	private caps;
	private capacitive: Branch[] = [];
	private coils;
	private readonly switching: boolean;
	private diodes;
	private readonly timers: Timer555[] = [];
	private clocked: (Timer555 | Converter)[];
	private amplifiers: OpAmp[];
	private outputs: Path[] = [];
	private stage: PowerStage;

	// A manual parameter experiment keeps the instantaneous terminal voltage.
	// The original schematic and the next simulation remain untouched.
	setCapacitance(uid: string, farads: number) {
		const cap = this.caps.find(c => c.part.uid === uid);
		if (!cap || !Number.isFinite(farads) || farads < 1e-12 || farads > 0.01)
			throw Error('请选择有效电容，范围 1 pF～10 mF');
		cap.farads = farads;
	}

	setPower(uid: string, name: string, value: number) { this.stage.set(uid, name, value); }
	reverseCurrentMa(part: RuntimePart) {
		const input = 1;
		const output = part.model === 'HIGH' ? 4 : part.model === 'BUCK' ? 5 : 0;
		if (!output || this.voltage(part.nets[output], part.nets[input]) === null) return;
		// Measure the net current through this device's active high-side paths.
		// Protection elsewhere on the board has already contributed to the solve.
		let incoming = 0;
		for (const b of part.model === 'HIGH' ? this.analog : this.clockedPaths) {
			if (b.part !== part) continue;
			if (b.from === input && b.to === output) incoming -= amps(this.v, b);
			if (b.to === input && b.from === output) incoming += amps(this.v, b);
		}
		return Math.max(0, incoming * 1000);
	}
	private mosfets;
	private clockedPaths: Path[] = [];
	private analog: Path[] = [];
	private passive: Path[] = [];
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
		this.fixed = new Map([[VCC, settings.vdd], ['+3V3', settings.vdd], ['3.3V', settings.vdd], ['+3.3V', settings.vdd], [GND, 0], ['5V', 5], ['+5V', 5]]);
		this.stage = new PowerStage(board.parts, mhz);
		const owned = ownedRails(board.parts);
		this.dynamicVdd = owned.has('3V3');
		if (this.dynamicVdd) for (const n of ['3V3','+3V3','3.3V','+3.3V']) this.fixed.delete(n);
		if (owned.has('5V')) for (const n of ['5V','+5V']) this.fixed.delete(n);
		// Stable ordering keeps captures independent of controller input order.
		this.nodes = new Set([...nodesOf(board)].sort());
		this.caps = board.parts.filter(p => p.farads).map(p => ({ ...route(p.nets[1], p.nets[2], 1), part: p, farads: p.farads! }));
		this.coils = board.parts.filter(p => p.henries).map(p => ({ ...route(p.nets[1], p.nets[2], 1), part: p, amps: 0, henries: p.henries! }));
		this.diodes = board.parts.filter(p => p.model === 'D').map(p => path(p, 2, 1, 0.5, 'A → K', 0.7));
		this.switching = board.parts.some(isConverter) || !!this.stage.gates.length;
		this.clocked = [];
		this.amplifiers = [];
		for (const p of board.parts) {
			if (p.model === 'NE555') {
				const timer = new Timer555(p, !this.fixed.has(p.nets[8]) && this.stage.active);
				this.timers.push(timer);
				this.clocked.push(timer);
			}
			if (isConverter(p)) this.clocked.push(new Converter(p, mhz));
			if (p.model === 'OPAMP') {
				if ((!this.fixed.get(p.nets[3]) && !this.stage.active) || p.nets[4] !== GND || this.fixed.has(p.nets[5]))
					throw Error(p.ref + ' · 运放需要 VCC 直连 3V3 或 5V，GND 接地，OUT 使用独立网络');
				this.amplifiers.push(new OpAmp(p));
			}
		}
		this.mosfets = board.parts.filter(p => p.model === 'NMOS').map(p => path(p, 3, 2, 0.1, 'D → S'));
		for (const { part } of this.mosfets) {
			if (part.nets[2] !== 'GND') throw Error(part.ref + ' · 低侧 N-MOS 的 S 应接 GND');
			this.diodes.push(path(part, 2, 3, 0.5, 'S → D（体二极管）', 0.7));
		}
		for (const p of this.stage.gates) this.diodes.push(path(p, 4, 1, 0.5, 'SW → VIN（体二极管）', 0.7));
		for (const { p, generic } of this.stage.regulators) {
			if (!generic) continue;
			if (p.nets[2] !== 'GND' || (this.fixed.has(p.nets[3]) || p.nets[1] === p.nets[3]))
				throw Error(p.ref + ' · LDO 的 GND 应接地，OUT 请用独立网络，不能接到固定电源或输入端');
		}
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
		const physical = this.outputs.length ? parts.concat(this.outputs) : parts;
		const floating = floatingNodes(this.fixed, this.nodes, physical, this.floating);
		for (const { part } of this.amplifiers) {
			for (const i of [1, 2])
				if (floating.has(part.nets[i])) throw Error(part.ref + ' · 运放 ' + (i === 1 ? 'IN+' : 'IN−') + ' 悬空，请检查输入与反馈');
		}
		for (const n of floating)
			this.previous.delete(n);
	}

	drive(drives: Branch[], closed: Set<string>, now: number) {
		this.passive = [];
		const parts = this.passive;
		this.stage.advance(now);
		this.stage.drive(closed, now);
		if (this.board.switches.length)
			this.closed = new Set(closed);
		for (const p of this.board.resistors)
			parts.push(path(p, 1, 2, this.settings.resistance.get(p.uid) ?? (p.ohms || 0.001), 'R'));
		for (const sw of this.board.switches) {
			parts.push(path(sw, 1, 2, 0.001, 'A'), path(sw, 3, 4, 0.001, 'B'));
			if (closed.has(sw.uid)) parts.push(path(sw, 1, 3, contactOhms, 'A → B'));
		}
		this.branches = drives.concat(parts);
		this.stride = 1;
		this.time = now;
		// Standalone circuits start at power-on. Firmware boards keep the
		// established DC starting point for pull-ups and bus filters.
		if (!this.v.size && this.caps.length && !this.board.analog && !this.stage.sources.length) {
			this.v = this.solve(this.branches.concat(this.clocked.flatMap(t => t.stamps())));
			for (const c of this.caps) c.drop = delta(this.v, c);
		}
		this.hold();
		this.settle();
		this.schedule(this.caps.length || this.coils.length ? now + 1 : Infinity);
	}

	private schedule(at: number) {
		this.next = Math.min(at, this.stage.next);
		for (const component of this.clocked)
			if ('next' in component) this.next = Math.min(this.next, component.next);
	}

	// Algebraic events at a single tick must not charge a capacitor or
	// integrate a coil twice. Freeze the two histories independently.
	private hold() {
		this.capacitive = this.caps.map(c => {
			// The tiny companion resistance is numerical. Its voltage drop
			// must not be integrated on every re-solve at this same tick.
			if (!this.v.size && this.fixed.has(c.a) && this.fixed.has(c.b)) c.drop = delta(this.fixed, c);
			return route(c.a, c.b, 1e-7, c.drop);
		});
		this.clockedPaths = this.clocked.flatMap(t => t.stamps());
		this.v = this.solve(this.branches.concat(this.capacitive, this.clockedPaths));
		for (const l of this.coils) {
			if (Math.abs(l.amps) > 1e-9 && Math.abs(delta(this.v, l)) > 1e5)
				throw Error(l.part.ref + ' · 断开后的电感缺少续流路径，请检查二极管方向或吸收支路');
		}
	}

	private settle() {
		if (!this.clocked.length) return false;
		for (let n = 0; n < 12; n++) {
			let changed = false;
			for (const t of this.clocked) changed = t.update(this.v, this.floating, this.time) || changed;
			if (!changed) return n > 0;
			this.hold();
		}
		throw Error('同一时刻反复翻转，请检查定时器和电源反馈回路');
	}

	advance(now: number) {
		if (now <= this.time || this.next === Infinity) return;
		this.stage.advance(now);
		const dt = now - this.time;
		const seconds = dt / (this.mhz * 1e6);
		const caps = this.caps.map(c => route(c.a, c.b, seconds / c.farads, c.drop));
		// Backward Euler Norton equivalent: i[n] = i[n-1] + dt * v[n]/L.
		const coils = this.coils.map(l => route(l.a, l.b, l.henries / seconds));
		const v = this.solve(this.branches.concat(caps, coils, this.clockedPaths));
		let change = 0;
		for (const c of this.caps) {
			const voltage = delta(v, c);
			change = Math.max(change, Math.abs(voltage - c.drop));
			c.drop = voltage;
		}
		let ramp = Infinity;
		for (const [i, coil] of this.coils.entries()) {
			const step = amps(v, coils[i]);
			coil.amps += step;
			// Bound current movement between switching events in physical
			// units, independent of the CPU frequency. The clocked component
			// also supplies hard deadlines for the PWM edges.
			if (this.switching && Math.abs(step) > 1e-12)
				ramp = Math.min(ramp, Math.max(1, Math.floor(dt * 0.004 / Math.abs(step))));
			change = Math.max(change, (this.switching ? 1 : 100) * Math.abs(step), Math.abs(delta(v, coil) - delta(this.v, coil)));
		}
		this.capacitive = caps;
		this.time = now;
		this.v = v;
		const flip = this.settle();
		const limit = this.clocked.length || this.coils.length ? 0.01 : this.board.analog ? 0.02 : 0.08;
		this.stride = flip ? 1 : Math.min(ramp, change > limit ? Math.max(1, this.stride >> 1)
			: change < limit / 2 ? Math.min(maxStride, this.stride * 2) : this.stride);
		// A small voltage increment over a short interval does not imply DC.
		// Slow RC networks can still have most of their charge ahead of them.
		const quiet = !this.clocked.length && !this.coils.length && dt >= maxStride && change <= 32 * Number.EPSILON;
		this.schedule(quiet ? Infinity : now + this.stride);
	}

	private point(parts: Branch[], sources: { a: string; b: string; amps: number }[], controls: Control[] = []) {
		try {
			return this.linear(parts, sources, controls);
		}
		catch (error) {
			if (!(error instanceof Error) || error.message !== '电路矩阵奇异' || !this.caps.length) throw error;
			// The 1e-12 S numerical reference can round away next to a
			// capacitor's 1e7 S hold. Retry only on unreferenced islands.
			// Keep these numerical anchors out of reference() and all meters.
			let floating = floatingNodes(this.fixed, this.nodes, parts);
			const anchors: Branch[] = [];
			for (const c of this.caps) {
				if (!floating.has(c.a) || !floating.has(c.b)) continue;
				// One reference per island avoids adding a discharge path
				// between two charged terminals of that same island.
				anchors.push(route(c.a, GND, 1e7));
				floating = floatingNodes(this.fixed, this.nodes, parts.concat(anchors));
			}
			if (!anchors.length) throw error;
			return this.linear(parts.concat(anchors), sources, controls);
		}
	}

	private linear(parts: Branch[], sources: { a: string; b: string; amps: number }[], controls: Control[]) {
		if (!this.amplifiers.length) return voltages(this.fixed, this.nodes, parts, sources, controls);
		const result = solveAmplifiers(this.amplifiers, this.fixed, this.nodes, parts, sources, controls);
		this.outputs = result.paths;
		return result.v;
	}

	private solve(parts: Branch[]) {
		const history = this.coils.filter(l => l.amps !== 0);
		let v = this.point(parts, history);
		if (!this.stage.active && !this.leds.length && !this.transistors.length && !this.diodes.length && !this.timers.length) {
			this.reference(parts);
			return v;
		}
		// Ideal NPN common emitter. IB through BE, IC limited by beta
		// and collector compliance, VCEsat = 0.2 V. No stored charge.
		const currentLimited = new Set<Branch>();
		for (let round = 0; round < (this.stage.active ? 80 : 24); round++) {
			const active = this.leds.filter(d => delta(v, d) > d.drop);
			const sources: { a: string; b: string; amps: number }[] = [...history];
			const analog = this.diodes.filter(d => delta(v, d) > d.drop);
			for (const timer of this.timers) {
				const up = timer.pullUp;
				if (up && delta(v, up) > up.drop) analog.push(up);
			}
			for (const mos of this.mosfets) {
				const { nets } = mos.part;
				if (v.get(nets[1])! - v.get(nets[2])! >= 2) analog.push(mos);
			}
			const controls: Control[] = [];
			if (this.stage.active) this.stage.stamp(v, analog, controls, round === 0, this.fixed);
			active.push(...analog);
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
			const result = this.point(physical, sources, controls);
			if ([...result].every(([n, value]) => Math.abs(value - v.get(n)!) < 1e-7)) {
				if (this.stage.active && (!round || !this.stage.finish(result, analog))) { v = result; continue; }
				this.analog = analog;
				this.reference(physical);
				for (const { part } of this.mosfets)
					if (this.floating.has(part.nets[1])) throw Error(part.ref + ' · N-MOS 栅极悬空，请加下拉或接入驱动');
				for (const p of this.stage.gates)
					if (this.floating.has(p.nets[3])) throw Error(p.ref + ' · PWM 悬空，请接驱动并加下拉');
				return result;
			}
			if (this.stage.active && round) this.stage.step(v, result);
			v = result;
		}
		throw new Error('非线性支路未收敛，请检查二极管、稳压器与三极管偏置');
	}

	currents() {
		return new Map(this.board.leds.map((p, i) => [p.uid, Math.max(0, amps(this.v, this.leds[i])) * 1000]));
	}

	voltage(a: string, b: string) {
		const va = this.v.get(a);
		const vb = this.v.get(b);
		return va === undefined || vb === undefined || this.floating.has(a) || this.floating.has(b) ? null : va - vb;
	}

	// Positive current leaves a component pin and enters its physical wire.
	terminalCurrents(emit: TerminalCurrent) {
		const pair = (p: RuntimePart, a: number, b: number, i: number) => {
			emit(p.uid, a, -i * 1000);
			emit(p.uid, b, i * 1000);
		};
		for (const group of [this.passive, this.clockedPaths, this.analog, this.outputs])
			for (const b of group) pair(b.part, b.from, b.to, amps(this.v, b));
		for (const [i, d] of this.leds.entries()) pair(this.board.leds[i], 2, 1, Math.max(0, amps(this.v, d)));
		for (const [i, b] of this.capacitive.entries()) pair(this.caps[i].part, 1, 2, amps(this.v, b));
		for (const l of this.coils) pair(l.part, 1, 2, l.amps);
		for (const { part, base, collector, beta } of this.transistors) {
			const ib = Math.max(0, amps(this.v, base));
			pair(part, 1, 2, ib);
			pair(part, 3, 2, Math.min(ib * beta, Math.max(0, amps(this.v, collector))));
		}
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
		for (const l of this.coils)
			add(l.part, this.terminal(l.part, '1') + ' → ' + this.terminal(l.part, '2'), l, l.amps);
		for (const component of this.clocked)
			for (const b of component.paths) add(b.part, b.path, b, this.clockedPaths.includes(b) || this.analog.includes(b) ? amps(this.v, b) : 0);
		for (const [i, amp] of this.amplifiers.entries()) {
			const active = this.outputs[i];
			for (const b of amp.paths)
				add(b.part, b.path, b, active.path === b.path ? amps(this.v, active) : 0);
		}
		for (const { p, tripped, on, s } of this.stage.sources) {
			if (selected && !selected.has(p.uid)) continue;
			const b = this.analog.find(b => b.part === p);
			add(p, tripped ? '过流保护 · 请断开再接通' : 'VBUS → GND', b ?? path(p, 1, 2, 1, ''), b ? amps(this.v, b) : 0);
			const row = readings[readings.length - 1];
			row.status = tripped ? '过流保护' : !on ? '断开' : -(row.ma ?? 0) >= s.limitMa - 1e-5 ? '限流' : '接通';
		}
		for (const { p, s } of this.stage.loads) {
			const b = this.analog.find(b => b.part === p);
			add(p, s.mode + ' · P → GND', b ?? path(p, 1, 2, 1, ''), b ? amps(this.v, b) : 0);
		}
		for (const p of this.stage.gates) {
			const b = this.analog.find(b => b.part === p && b.from === 1);
			add(p, 'VIN → SW', b ?? path(p, 1, 4, 1, ''), b ? amps(this.v, b) : 0);
		}
		for (const { p, spec, temp, watts, hot, generic } of this.stage.regulators) {
			if (selected && !selected.has(p.uid)) continue;
			const pass = this.analog.find(b => b.part === p && b.to === spec.output);
			if (generic) {
				add(p, 'IN → OUT', pass ?? path(p, 1, 3, 1, ''), pass ? amps(this.v, pass) : 0);
				continue;
			}
			const bias = this.analog.find(b => b.part === p && b.to === spec.ground)!;
			const vin = this.voltage(bias.a, bias.b), vout = this.voltage(p.nets[spec.output], bias.b);
			const current = pass ? amps(this.v, pass) : 0;
			add(p, 'IN → OUT', pass ?? path(p, spec.input, spec.output, 1, ''), current);
			Object.assign(readings[readings.length - 1], { vin, vout, watts, temperatureC: temp,
				status: hot ? '热保护' : !pass ? '截止' : current >= spec.limit - 1e-6 ? '限流' :
					(vout ?? 0) < spec.volts - current * 0.05 - 1e-5 ? '压差不足' : '稳压' });
			add(p, bias.path, bias, amps(this.v, bias));
		}
		for (const b of this.mosfets) add(b.part, b.path, b, this.analog.includes(b) ? amps(this.v, b) : 0);
		for (const b of this.diodes) add(b.part, b.path, b, Math.max(0, amps(this.v, b)));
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
