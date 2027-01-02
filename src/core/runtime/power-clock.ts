import type { TimedChip } from '../contracts/index.ts';

// Keep the circuit clock monotonic across a real MCU restart. Local device
// deadlines and instruction breakpoints are relative to the new boot epoch.
export function powerClock(initial: TimedChip): TimedChip {
	if (!initial.coldBoot || initial.setPowered) return initial;
	let cpu = initial;
	let epoch = 0;
	let held: number | undefined;
	let boots = 0;
	let retired: number[] = [];
	const debug = initial.debug;
	const ticks = () => held ?? epoch + cpu.cycles();
	return {
		setPowered(on) {
			if (on === (held === undefined)) return;
			if (!on) { held = ticks(); return; }
			const restart = cpu.coldBoot!;
			const replacement = restart(cpu.flashSnapshot?.());
			if (debug) retired = Array.from({length: debug.coreCount ?? 1}, (_, i) =>
				(retired[i] ?? 0) + cpu.debug!.retired(i));
			cpu.free();
			cpu = replacement;
			epoch = held!;
			held = undefined;
			boots++;
		},
		cycles: ticks,
		cycles_per_us: () => cpu.cycles_per_us(),
		get next() { return held === undefined ? epoch + (cpu.next ?? Infinity) : Infinity; },
		get fault() { return held === undefined ? cpu.fault : undefined; },
		run(end) {
			if (held !== undefined) { held = end; return 0; }
			return cpu.run(end - epoch);
		},
		tickOne: initial.tickOne ? () => {
			if (held === undefined) return cpu.tickOne!();
			held++;
			return 0;
		} : undefined,
		update: (now, flags) => held === undefined && !!cpu.update?.(now - epoch, flags),
		pad: pin => cpu.pad(pin),
		pinConfiguration: pin => held === undefined ? cpu.pinConfiguration?.(pin) : undefined,
		receive: (levels, volts, vdd, now) => cpu.receive(levels, volts, vdd, now === undefined ? undefined : now - epoch),
		setInput: (name, value) => !!cpu.setInput?.(name, value),
		uartObserved: initial.uartObserved,
		uart: () => cpu.uart(),
		flashSnapshot: initial.flashSnapshot && (() => cpu.flashSnapshot!()),
		interruptCounts: initial.interruptCounts && (() => cpu.interruptCounts!()),
		debug: debug && {
			coreCount: debug.coreCount, pcAlignment: debug.pcAlignment, ram: debug.ram,
			state: i => held === undefined ? cpu.debug!.state?.(i) ?? 'ready' : 'held',
			nextInstruction: i => held === undefined ? epoch + cpu.debug!.nextInstruction(i) : ticks() + 1,
			peek: a => cpu.debug!.peek(a),
			registers: i => ({ ...cpu.debug!.registers(i), 'POWER.on': Number(held === undefined), 'POWER.restarts': boots }),
			retired: i => (retired[i ?? 0] ?? 0) + cpu.debug!.retired(i),
			pc: debug.pc && (i => cpu.debug!.pc!(i)),
			accesses: debug.accesses && (i => held === undefined ? cpu.debug!.accesses!(i) : []),
		},
		free: () => cpu.free(),
	};
}
