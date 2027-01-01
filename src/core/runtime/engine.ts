import type { Electrical, RuntimeCircuit } from '../circuit/types.ts';
import type { TimedChip } from '../contracts/index.ts';
import type { Branch, BranchReading, CircuitSolver, PadReading, SolverFactory } from '../solver/index.ts';
import { resolveSupplyTopology } from '../circuit/topology.ts';
import { contacts, isSource, powerSettings, regulatorSpec, type Power } from '../devices/power.ts';
import { PortAlarms } from './port-alarms.ts';
import { ProcessorClock } from '../scheduler/processors.ts';

export interface PeripheralBus {
	readonly queued: boolean;
	switchable?: boolean;
	readonly next: number;
	stamp(branches: Branch[]): void;
	observe(now: number, net: CircuitSolver): boolean;
	sample(now: number, net: CircuitSolver): void;
	advance(us: number): void;
	measurements(net: CircuitSolver, selected?: ReadonlySet<string>): BranchReading[];
	stop(): void;
}

export interface ElectricalState {
	ports: Map<number, Omit<PadReading, 'quality'> & { quality?: PadReading['quality'] }>;
	levels: Map<number, boolean>;
	currents: Map<string, number>;
	loads: { uid: string; r: number; drop: number | null; ma: number | null }[];
	issues: string[];
	warnings: string[];
}

export function initialState(issues: string[] = []): ElectricalState {
	return { ports: new Map(), levels: new Map(), currents: new Map(), loads: [], issues, warnings: [] };
}

export interface RuntimeSink {
	state: ElectricalState;
	recordSample?(us: number, network?: CircuitSolver): void;
	recorder?: { observe(ps: number, v: ReadonlyMap<string, number>, floating: ReadonlySet<string>): void };
}

type OnSample = (ps: number, net: CircuitSolver) => void;

// One shared, event-driven simulation clock. Host work budgets can yield at
// settled boundaries only. The session owns the primary CPU until stopped.
export class TimedEngine<P extends PeripheralBus = PeripheralBus, B extends RuntimeCircuit = RuntimeCircuit> {
	readonly cpu: TimedChip;
	protected readonly board: B;
	private readonly settings: Electrical;
	private readonly network: CircuitSolver;
	readonly clock: ProcessorClock;
	readonly peripherals: P;
	private closed = new Set<string>();
	private readonly overrides = new Map<string, Power>();
	power(uid: string) { return this.overrides.get(uid); }
	private supplyBoard() {
		if (!this.overrides.size) return this.board;
		return { ...this.board, parts: this.board.parts.map(p => this.overrides.has(p.uid) ? { ...p, power: this.overrides.get(p.uid)! } : p) };
	}
	private dirty = true;
	private running = true;
	private advancing = false;
	private lastSample = -1;
	readonly portAlarms: PortAlarms;
	private conflicts = new Map<string, string>();
	private alarms = new Set<string>();
	get conflictNets(): ReadonlySet<string> { return this.alarms; }
	private topology?: ReturnType<typeof resolveSupplyTopology>;

	constructor(cpu: TimedChip, board: B, settings: Electrical, cpus: ReadonlyMap<string, TimedChip>, createSolver: SolverFactory<B>, peripherals: P) {
		this.cpu = cpu;
		this.board = board;
		for (const p of contacts(board)) if (p.power?.enabled) this.closed.add(p.uid);
		this.settings = settings;
		this.clock = new ProcessorClock(board, cpus, !board.controllers.length ? cpu : undefined);
		if (board.controllers.length && this.clock.processors[0].cpu !== cpu)
			throw new Error('索引主控已变化');
		this.peripherals = peripherals;
		if (board.parts?.some(isSource)) peripherals.switchable = true;
		this.network = createSolver(board, settings, this.clock.mhz);
		this.portAlarms = new PortAlarms(board);
	}

	setPower(uid: string, name: string, value: number) {
		if (!this.running || !this.network.setPower) throw Error('此求解器不支持电源设置');
		const part = this.board.parts.find(p => p.uid === uid);
		if (!part?.power) throw Error('未找到电源或负载');
		const next = powerSettings(part.profile, { ...(this.overrides.get(uid) ?? part.power), [name]: value });
		if (name === 'volts') {
			const parts = this.supplyBoard().parts.map(p => p.uid === uid ? { ...p, power: next } : p);
			resolveSupplyTopology({ ...this.board, parts }, this.closed);
		}
		this.network.setPower(uid, name, value);
		this.overrides.set(uid, next);
		this.topology = undefined;
		this.dirty = true;
	}

	readonly capacitance = new Map<string, number>();
	setCapacitance(uid: string, farads: number) {
		if (!this.running || !this.network.setCapacitance) throw Error('此求解器不支持调整电容');
		this.network.setCapacitance(uid, farads);
		this.capacitance.set(uid, farads);
		this.dirty = true;
	}

	setLoad(uid: string, value: number) {
		if (!this.running || !this.board.resistors.some(r => r.uid === uid && r.ohms) || !Number.isFinite(value) || value < 1 || value > 1e8)
			throw new Error('负载无效');
		this.settings.resistance.set(uid, value);
		this.dirty = true;
	}

	// High-impedance measurement. Never advance the circuit or ground a floating node.
	readVoltage(positive: string, negative: string) {
		return this.network.voltage(positive, negative);
	}

	measurements(selected?: ReadonlySet<string>) {
		const rows = this.network.measurements(selected).concat(this.peripherals.measurements(this.network, selected));
		for (const processor of this.clock.processors) {
			if (selected && !selected.has(processor.binding.part.uid)) continue;
			const reading = processor.supplyReading(this.network);
			if (reading) rows.push(reading);
		}
		return rows;
	}

	setContact(uid: string, closed: boolean) {
		if (!this.running || !contacts(this.board).some(s => s.uid === uid))
			throw new Error('未绑定触片');
		if (closed) {
			const next = new Set(this.closed).add(uid);
			resolveSupplyTopology(this.supplyBoard(), next);
			this.closed = next;
		}
		else this.closed.delete(uid);
		this.topology = undefined;
		this.dirty = true;
	}

	stop() {
		if (!this.running)
			return;
		this.running = false;
		const errors: unknown[] = [];
		for (const release of [() => this.peripherals.stop(), () => this.clock.stop(), () => this.network.dispose?.()]) {
			try { release(); }
			catch (error) { errors.push(error); }
		}
		if (errors.length) throw new AggregateError(errors, '释放仿真组件失败');
	}

	private drive(now: number) {
		this.lastSample = -1;
		const pads: Branch[] = [];
		for (const processor of this.clock.processors)
			processor.stamp(pads);
		this.peripherals.stamp(pads);
		this.network.drive(pads, this.closed, now);
		this.dirty = false;
	}

	private settle(now: number) {
		const net = this.network;
		for (let iteration = 0; iteration < 12; iteration++) {
			if (this.dirty)
				this.drive(now);
			if (this.clock.processors.some(processor => processor.checkPower(net)) || this.peripherals.observe(now, net)) {
				this.dirty = true;
				continue;
			}
			for (const processor of this.clock.processors)
				processor.sample(net, now);
			this.peripherals.sample(now, net);
			return;
		}
		throw new Error('同一时刻的引脚状态未收敛');
	}

	private publish(sim: RuntimeSink, now: number, onSample?: OnSample) {
		if (this.lastSample === now)
			return;
		this.lastSample = now;
		const ps = Math.round(now * 1e6 / this.clock.mhz);
		sim.recorder?.observe(ps, this.network.v, this.network.floating);
		for (const processor of this.clock.processors)
			processor.measure(this.network);
		this.alarms.clear();
		const { root, high, low, fixed } = this.topology ??= resolveSupplyTopology(this.supplyBoard(), this.closed);
		const drivers = new Map<string, { volts: number; name: string }>([
			[high, { volts: this.settings.vdd, name: '3V3' }], [low, { volts: 0, name: 'GND' }], [root('5V'), { volts: 5, name: '5V' }],
		]);
		for (const n of drivers.keys()) if (n !== low && !fixed.has(n)) drivers.delete(n);
		for (const p of this.board.parts) {
			if (p.model !== 'LDO' && !(isSource(p) && this.closed.has(p.uid))) continue;
			const out = p.nets[p.model === 'LDO' ? regulatorSpec(p.profile).output : 1];
			drivers.set(root(out), { volts: this.network.v.get(out)!, name: p.ref + '.OUT' });
		}
		for (const p of this.clock.processors) {
			for (const [io, port] of p.ports) {
				if (port.drive === null)
					continue;
				const wire = root(p.binding.gpio.get(io)!);
				const name = `${p.binding.part.ref}.IO${io}`;
				const prior = drivers.get(wire);
				if (prior && Math.abs(prior.volts - port.drive) > 0.05) {
					for (const net of this.network.v.keys()) if (root(net) === wire) this.alarms.add(net);
				}
				if (prior && Math.abs(prior.volts - port.drive) > 0.05 && !this.conflicts.has(wire))
					this.conflicts.set(wire, `${prior.name} 与 ${name} 在同一网络反向驱动 · ${(now / this.clock.mhz).toFixed(3)} µs`);
				drivers.set(wire, { volts: port.drive, name });
			}
		}
		const primary = this.clock.processors[0];
		if (primary) {
			sim.state.ports = primary.ports;
			sim.state.levels = primary.levels;
		}
		sim.state.currents = this.network.currents();
		for (const [i, p] of this.board.resistors.entries()) {
			const r = this.settings.resistance.get(p.uid) ?? p.ohms!;
			const drop = this.network.voltage(p.nets[1], p.nets[2]);
			sim.state.loads[i] = { uid: p.uid, r, drop, ma: drop === null ? null : drop * 1000 / (r || 0.001) };
		}
		this.portAlarms.observe(this.network, now / this.clock.mhz, this.clock.processors);
		sim.recordSample?.(now / this.clock.mhz, this.network);
		onSample?.(ps, this.network);
	}

	// Returns the actual tick, including when the caller requested a yield.
	runUntil(sim: RuntimeSink, end: number, onSample?: OnSample, shouldYield?: (events: number) => boolean) {
		if (!this.running || this.advancing)
			throw new Error(this.running ? '时钟正在推进' : '联算已停止');
		const mhz = this.clock.mhz;
		let now = this.cpu.cycles();
		if (!Number.isSafeInteger(end) || end < now)
			throw new Error('仿真目标周期无效');
		this.advancing = true;
		try {
			if (this.dirty || this.peripherals.queued) {
				this.settle(now);
				this.publish(sim, now, onSample);
			}
			let events = 0;
			while (now < end) {
				const releaseAt = this.peripherals.next;
				const due = Math.min(end, this.network.next, releaseAt, now + (this.clock.processors.length > 1 ? 2048 : 131072));
				const step = this.clock.run(now, due);
				now = step.now;
				this.peripherals.advance(now / mhz);
				// Releasing a stretched clock changes the circuit even if no
				// master pad changes. Capture the deadline before settle clears it.
				const electricalEvent = this.network.next !== Infinity || now === releaseAt;
				this.network.advance(now);
				if (electricalEvent)
					this.settle(now);
				for (const processor of this.clock.processors) {
					if (processor.update(now))
						this.dirty = true;
				}
				const changed = this.dirty;
				if (changed)
					this.settle(now);
				if (electricalEvent || step.flags || changed || now === end)
					this.publish(sim, now, onSample);
				if (shouldYield?.(++events))
					break;
			}
			this.publish(sim, now, onSample);
			sim.state.warnings = [...this.board.warnings, ...sim.state.issues, ...this.conflicts.values(), ...this.portAlarms.messages()];
			for (const processor of this.clock.processors) {
				if (!processor.powered) sim.state.warnings.push(processor.binding.part.ref + ' · 供电不足，等待上电复位');
				const fault = processor.cpu.fault;
				if (fault)
					sim.state.warnings.push(this.clock.processors.length > 1 ? `${processor.binding.part.ref} · ${fault}` : fault);
			}
			return now;
		}
		finally {
			this.advancing = false;
			for (const processor of this.clock.processors)
				processor.console.append(processor.cpu.uart());
		}
	}
}
