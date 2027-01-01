import type { PinDevice } from '../contracts/index.ts';
import type { RuntimeCircuit } from '../circuit/types.ts';
import type { Branch, BranchReading, CircuitSolver } from '../solver/index.ts';
import { PinChannel } from '../solver/pin-channel.ts';

// Board assemblers install trusted components. A generic external pin device
// receives only the levels on its own terminals through the narrower attach().
export interface PeripheralComponent {
	readonly ref?: string;
	readonly channel?: PinChannel;
	readonly labels?: readonly string[];
	readonly supply?: { readonly branch: Branch; readonly positive?: string; refresh: () => boolean };
	readonly next?: number; // absolute simulation ticks
	readonly queued?: boolean;
	powerLost?(): void;
	advance?(us: number): void;
	stamp?(branches: Branch[]): void;
	observe?(now: number, net: CircuitSolver): boolean;
	sample?(now: number, net: CircuitSolver): void;
	stop?(): void;
}

export class Peripherals {
	private components = new Map<string, PeripheralComponent>();
	private stopped = false;
	private dark = new Set<PeripheralComponent>();
	switchable = false;

	install(uid: string, component: PeripheralComponent) {
		if (this.stopped)
			throw Error('外设调度已停止');
		if (!uid?.trim() || this.components.has(uid))
			throw Error('外设缺少标识或重复接入 · ' + uid);
		if (component.supply && component.channel) {
			const { a, b } = component.supply.branch;
			component.channel.connectSupply(a, b);
		}
		this.components.set(uid, component);
	}

	attach(board: Pick<RuntimeCircuit, 'parts' | 'omitted'>, device: PinDevice) {
		const available = new Set(board.parts.flatMap(part => part.nets.slice(1)));
		if (!device.uid || !device.ref || !device.nets.size || board.parts.some(p => p.uid === device.uid)
			|| board.omitted?.some(p => p.uid === device.uid))
			throw Error('外部引脚器件缺少标识或重复接入');
		for (const [id, net] of device.nets) {
			if (!Number.isSafeInteger(id) || id < 0 || !available.has(net) || net.startsWith('\0'))
				throw Error('外部引脚器件连接无效 · ' + net);
		}
		this.install(device.uid, {
			ref: device.ref,
			channel: new PinChannel(new Map(device.nets), device.port),
			get next() { return device.next; },
			stop: () => device.stop?.(),
		});
	}

	get queued() {
		for (const component of this.components.values())
			if (component.queued) return true;
		return false;
	}

	get next() {
		let due = Infinity;
		for (const [uid, component] of this.components) {
			if (this.dark.has(component)) continue;
			const tick = component.next ?? Infinity;
			if (tick !== Infinity && (!Number.isSafeInteger(tick) || tick < 0))
				throw Error('外设调度时刻无效 · ' + uid);
			due = Math.min(due, tick);
		}
		return due;
	}

	advance(us: number) {
		for (const component of this.components.values())
			component.advance?.(us);
	}

	stamp(branches: Branch[]) {
		for (const component of this.components.values()) {
			if (!this.dark.has(component)) component.stamp?.(branches);
			if (component.supply) branches.push(component.supply.branch);
		}
		for (const component of this.components.values())
			component.channel?.stamp(branches);
	}

	// Never short-circuit: all participants must see the same solved network.
	observe(now: number, net: CircuitSolver) {
		let changed = false;
		for (const component of this.components.values()) {
			// A switched or overloaded regulator can collapse after the
			// schematic passed its static checks. Do not acknowledge a bus
			// request from a device with no usable local supply.
			if (component.supply && net.floating) {
				const { a, b } = component.supply.branch;
				const volts = net.voltage(a, b);
				if (this.switchable) {
					const off = (volts ?? 0) < (this.dark.has(component) ? 3 : 2.95);
					if (off !== this.dark.has(component)) {
						if (component.channel) component.channel.powered = !off;
						if (off) { this.dark.add(component); component.powerLost?.(); }
						else this.dark.delete(component);
						component.supply.refresh();
						changed = true;
					}
					if (off || (volts ?? 0) < 2.999) continue;
				}
				if (volts !== null && (volts < 2.999 || volts > 3.601))
					throw Error((component.ref ?? '外设') + ' · ' + (volts < 3 ? '供电欠压' : '供电过压')
						+ ' ' + volts.toFixed(3) + ' V，请检查供电与负载');
			}
			if (component.channel?.sample(net, now)) changed = true;
		}
		for (const component of this.components.values()) {
			if (this.dark.has(component)) continue;
			if (component.observe?.(now, net)) changed = true;
			// A command or conversion deadline can change the power draw
			// even when all signal pins remain high impedance.
			if (component.supply?.refresh()) changed = true;
		}
		return changed;
	}

	// Called after the last same-tick re-solve.
	sample(now: number, net: CircuitSolver) {
		for (const component of this.components.values())
			if (!this.dark.has(component)) component.sample?.(now, net);
	}

	terminalCurrents(net: CircuitSolver, emit: (uid: string, role: string, ma: number) => void) {
		for (const [uid, { channel, labels, supply }] of this.components) {
			channel?.measure(net);
			if (supply) {
				const { a, b, r } = supply.branch;
				const ma = (net.voltage(a, b) ?? 0) * 1000 / r;
				emit(uid, supply.positive ?? 'VDD', -ma - (channel?.sourceMa ?? 0));
				emit(uid, 'GND', ma + (channel?.sinkMa ?? 0));
			}
			if (channel && labels) {
				for (const [io, port] of channel.ports)
					if (labels[io]) emit(uid, labels[io], port.ma);
			}
		}
	}

	measurements(net: CircuitSolver, selected?: ReadonlySet<string>) {
		const result: BranchReading[] = [];
		if (!net.v.size) return result;
		for (const [uid, { channel, ref, labels, supply }] of this.components) {
			if (selected && !selected.has(uid)) continue;
			if (supply) {
				const { a, b, r } = supply.branch;
				const drop = net.voltage(a, b);
				result.push({ uid, ref: ref ?? uid, path: (supply.positive ?? 'VDD') + ' → GND（估算）', drop, ma: drop === null ? null : drop * 1000 / r });
			}
			if (!channel) continue;
			channel.measure(net);
			for (const [io, { volts, ma }] of channel.ports) {
				const pin = labels?.[io] ?? String(io);
				// PinChannel is positive out of the device. This path is into VSS.
				result.push({ uid, ref: ref ?? uid, path: `${pin} → VSS`, drop: volts, ma: volts === null ? null : ma ? -ma : 0 });
			}
		}
		return result;
	}

	stop() {
		if (this.stopped) return;
		this.stopped = true;
		const errors: unknown[] = [];
		for (const component of this.components.values()) {
			try { component.stop?.(); }
			catch (error) { errors.push(error); }
		}
		this.components.clear();
		this.dark.clear();
		if (errors.length) throw new AggregateError(errors, '外设释放失败');
	}
}
