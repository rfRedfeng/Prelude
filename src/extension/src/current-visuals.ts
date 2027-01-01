import type { CircuitSolver } from '../../core/solver/solver.ts';
import type { Board } from './board.ts';
import type { Simulation } from './session.ts';
import { targets } from './firmware.ts';
import { definition } from './registry.ts';
import { ChargeWindow, WireFlow } from './wire-flow.ts';

// Per-run visual measurements. The instrument and GPIO APIs keep instantaneous
// values. This observer neither schedules a sample nor advances the engine.
export class CurrentVisuals {
	private readonly window: ChargeWindow;
	private readonly lamps = new Map<string, number>();
	private readonly ports = new Map<string, Map<number, number>>();
	private readonly roles = new Map<string, Map<string, number>>();
	private readonly graph?: WireFlow;
	private alarms = new Set<string>();
	private shown = false;

	constructor(board: Board) {
		if (board.powerPads) {
			try { this.graph = new WireFlow(board); }
			catch { board.warnings.push('无法解析导线坐标，已关闭电流动画'); }
		}
		let size = this.graph?.size ?? 0;
		for (const p of board.leds) this.lamps.set(p.uid, size++);
		this.window = new ChargeWindow(size);
		if (!this.graph) return;
		for (const { part } of board.controllers) {
			const terminals = targets.get(part.profile).terminals;
			const pins = new Map<number, number>();
			for (const p of definition(part.profile).pins) {
				const io = terminals.get(p.role);
				if (io !== undefined) pins.set(io, Number(p.number));
			}
			this.ports.set(part.uid, pins);
		}
		for (const p of board.parts)
			this.roles.set(p.uid, new Map(definition(p.profile).pins.map(pin => [pin.role, Number(pin.number)])));
	}

	private emit = (uid: string, pin: number, ma: number) => {
		const at = this.graph?.pins.get(uid)?.get(pin);
		if (at !== undefined && Number.isFinite(ma)) this.window.sample[at] += ma;
	};

	observe(us: number, sim: Simulation, net: CircuitSolver) {
		this.window.advance(us);
		if (this.shown) {
			this.alarms.clear();
			this.shown = false;
		}
		const { sample } = this.window;
		sample.fill(0);
		for (const [uid, i] of this.lamps) sample[i] = sim.state.currents.get(uid) ?? 0;
		if (!this.graph || !net.terminalCurrents) return;
		net.terminalCurrents(this.emit);
		for (const core of sim.processors ?? []) {
			const uid = core.binding.part.uid;
			core.supplyCurrents(net, this.emit);
			for (const [io, pin] of this.ports.get(uid) ?? []) {
				const port = core.ports.get(io);
				if (port) this.emit(uid, pin, port.ma);
			}
		}
		const engine = sim.engine;
		if (engine && 'peripherals' in engine) {
			engine.peripherals.terminalCurrents(net, (uid, role, ma) => {
				const pin = this.roles.get(uid)?.get(role);
				if (pin !== undefined) this.emit(uid, pin, ma);
			});
			for (const [uid, gen] of engine.peripherals.generators) {
				const ma = gen.snapshot().ma ?? 0;
				this.emit(uid, 1, ma);
				this.emit(uid, 2, -ma);
			}
			for (const name of engine.conflictNets) this.alarms.add(name);
		}
	}

	pausedSwitch() {
		const before = this.window.sample.slice();
		return () => this.window.restartChanged(before);
	}

	led(uid: string) {
		const i = this.lamps.get(uid);
		return i === undefined ? undefined : Math.max(0, this.window.mean(i));
	}

	flows(includeSmall = false) {
		this.shown = true;
		return this.graph?.read(this.window, this.alarms, includeSmall) ?? [];
	}
}
