import type { RuntimeCircuit, ControllerBinding } from '../circuit/types.ts';
import type { TimedChip } from '../contracts/index.ts';
import { FirmwareLog, FirmwareStopped } from './firmware-log.ts';
import type { Branch, CircuitSolver, TerminalCurrent } from '../solver/solver.ts';
import { PinChannel } from '../solver/pin-channel.ts';
import { event } from '../contracts/index.ts';

export type { PadReading } from '../solver/pin-channel.ts';

// Physical time only. No CPU, GPIO, firmware or UART is created for this clock.
export function circuitClock(): TimedChip {
	let ticks = 0;
	return {
		run(end) { ticks = end; return 0; },
		cycles: () => ticks,
		cycles_per_us: () => 100,
		uart: () => '',
		pad() { throw Error('纯电路没有处理器端口'); },
		receive() {},
		free() {},
	};
}

export class Processor extends PinChannel {
	binding: ControllerBinding;
	cpu: TimedChip;
	console = new FirmwareLog();
	flags = 0;
	private load?: Branch;

	constructor(binding: ControllerBinding, cpu: TimedChip) {
		super(binding.gpio, cpu);
		this.binding = binding;
		this.cpu = cpu;
		const { supply, part } = binding;
		if (supply) {
			const a = part.nets[supply.positive], b = part.nets[supply.negative];
			this.connectSupply(a, b);
			this.load = { a, b, drop: 0, r: 3300 / supply.nominalMa };
		}
	}

	override stamp(branches: Branch[]) {
		super.stamp(branches);
		if (this.load) branches.push(this.load);
	}

	checkPower(net: CircuitSolver) {
		if (!this.load || !this.cpu.setPowered) return false;
		const volts = net.voltage(this.load.a, this.load.b) ?? 0;
		const on = volts >= (this.powered ? 2.95 : 3.0);
		if (this.powered === on) return false;
		this.cpu.setPowered(on);
		this.powered = on;
		return true;
	}

	override sample(net: CircuitSolver, now?: number) {
		if (this.load && this.powered) {
			const volts = net.voltage(this.load.a, this.load.b);
			if (volts === null || !Number.isFinite(volts) || (volts < 2.999 && !this.cpu.setPowered) || volts > 3.601) {
				const cause = volts === null ? '供电悬空' : (volts < 3 ? '供电欠压' : '供电过压') + ' ' + volts.toFixed(3) + ' V';
				throw Error(this.binding.part.ref + ' · ' + cause + '，请检查稳压器、负载和接地');
			}
		}
		return super.sample(net, now);
	}

	supplyReading(net: CircuitSolver) {
		if (!this.load || !net.v.size) return;
		const { uid, ref } = this.binding.part;
		const { a, b, r } = this.load;
		const drop = net.voltage(a, b);
		return { uid, ref, path: 'VDD → GND（内核估算）', drop, ma: drop === null ? null : drop * 1000 / r };
	}

	supplyCurrents(net: CircuitSolver, emit: TerminalCurrent) {
		const { part, supply } = this.binding;
		if (!supply || !this.load) return;
		const { a, b, r } = this.load;
		const ma = (net.voltage(a, b) ?? 0) * 1000 / r;
		emit(part.uid, supply.positive, -ma - this.sourceMa);
		emit(part.uid, supply.negative, ma + this.sinkMa);
	}

	update(now: number) {
		const peripheral = this.cpu.update?.(now, this.flags);
		return !!(this.flags & event.pads) || !!peripheral;
	}
}

// A CPU can yield at a GPIO write earlier than its requested deadline.
// With multiple CPUs, only advance past a cycle when EVERY CPU has reached
// it with the old inputs. Commit all pad changes together in TimedEngine.
// The single-CPU fast path retains its hardware-event deadlines.
export class ProcessorClock {
	readonly processors: Processor[];
	readonly mhz: number;
	private ticks?: (() => number)[];
	private stopped = false;
	private idle?: TimedChip;

	constructor(board: RuntimeCircuit, cpus: ReadonlyMap<string, TimedChip>, idle?: TimedChip) {
		if (idle && !cpus.size && !board.controllers.length) {
			this.processors = [];
			this.idle = idle;
			this.mhz = idle.cycles_per_us();
			return;
		}
		if (!board.controllers.length || cpus.size !== board.controllers.length || new Set(cpus.values()).size !== cpus.size)
			throw new Error('主控和独立处理器实例未一一对应');
		this.processors = board.controllers.map((binding) => {
			const cpu = cpus.get(binding.part.uid);
			if (!cpu)
				throw new Error(`${binding.part.ref} 缺少独立处理器`);
			return new Processor(binding, cpu);
		});
		this.mhz = this.processors[0].cpu.cycles_per_us();
		if (!Number.isFinite(this.mhz) || this.mhz <= 0 || this.processors.some(p => p.cpu.cycles_per_us() !== this.mhz || p.cpu.cycles() !== 0))
			throw new Error('当前只支持从周期零同时启动的同频主控');
		if (cpus.size > 1 && this.processors.every(p => p.cpu.tickOne))
			this.ticks = this.processors.map(p => p.cpu.tickOne!.bind(p.cpu));
	}

	stop() {
		if (this.stopped)
			return;
		this.stopped = true;
		// Drop the bound Wasm entry points too. The session owns the first
		// CPU for compatibility with the legacy single-controller path.
		this.ticks = undefined;
		const errors: unknown[] = [];
		for (const processor of this.processors.slice(1)) {
			try { processor.cpu.free(); }
			catch (error) { errors.push(error); }
		}
		if (errors.length) throw new AggregateError(errors, '释放副主控失败');
	}

	run(before: number, deadline: number) {
		if (this.stopped)
			throw new Error('处理器时钟已停止');
		const list = this.processors;
		let target = deadline;
		for (const processor of list)
			target = Math.min(target, processor.cpu.next ?? Infinity);
		if (!Number.isSafeInteger(target) || target <= before)
			throw new Error('主控时钟边界无效');
		if (this.idle) {
			this.idle.run(target);
			return { now: target, flags: 0 };
		}
		let now = before;
		let flags = 0;
		// Never skip a cycle. Only prepare the cores and read their absolute
		// counters once per interval, leaving the inner loop allocation-free.
		if (this.ticks) {
			for (const { cpu, binding } of list) {
				if (cpu.cycles() !== before || cpu.run(before) !== 0)
					throw new FirmwareStopped(`${binding.part.ref} 主控未就绪或时钟失步`);
			}
			do {
				for (let i = 0; i < list.length; i++) {
					list[i].flags = this.ticks[i]();
					flags |= list[i].flags;
				}
				now++;
			} while (!flags && now < target);
			for (const p of list) {
				if (p.flags & event.stopped || p.cpu.cycles() !== now)
					throw new FirmwareStopped(`${p.binding.part.ref} 主控停止或时钟失步`);
			}
			return { now, flags };
		}
		do {
			const boundary = list.length === 1 ? target : now + 1;
			for (let i = 0; i < list.length; i++) {
				const p = list[i];
				p.flags = p.cpu.run(boundary);
				if (p.flags & event.stopped)
					throw new FirmwareStopped(`${p.binding.part.ref} 主控停止或请求重启`);
				flags |= p.flags;
				const cycle = p.cpu.cycles();
				if (!Number.isSafeInteger(cycle) || cycle <= now || cycle > boundary || (list.length > 1 && cycle !== boundary))
					throw new Error(`${p.binding.part.ref} 主控未停在约定的时钟边界 ${now} → ${cycle} / ${boundary}`);
				if (list.length === 1)
					return { now: cycle, flags };
			}
			now = boundary;
		} while (!flags && now < target);
		return { now, flags };
	}
}
