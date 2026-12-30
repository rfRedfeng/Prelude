import type { ClockSnapshot, ProcessorDebug, TimedChip } from '../contracts/index.ts';

export function inspectClock(cpu: TimedChip, registers: Readonly<Record<string, number>>): ClockSnapshot {
	const ticks = cpu.cycles();
	const ticksPerUs = cpu.cycles_per_us();
	const clock: ClockSnapshot = { ticksPerUs, ticks, timeUs: ticks / ticksPerUs };
	// Only the STM32 machine reports HCLK in Hz. Reuse this inspection's
	// register snapshot to avoid a second read or an inferred hardware rate.
	if (Number.isSafeInteger(registers.HCLK) && registers.HCLK > 0)
		clock.hclkHz = registers.HCLK;
	return clock;
}

function checkCore(debug: ProcessorDebug, core: number) {
	if (!Number.isSafeInteger(core) || core < 0 || core >= (debug.coreCount ?? 1))
		throw Error('无效的处理器核编号');
}

export function inspectCore(debug: ProcessorDebug, core = 0) {
	checkCore(debug, core);
	const registers = debug.registers(core);
	return {
		core, registers, pc: debug.pc?.(core) ?? registers.PC, retired: debug.retired(core),
		state: debug.state?.(core), accesses: debug.accesses?.(core) ?? [],
	};
}

// Never route a debugger request through a bus that could consume RX data,
// clear a flag or execute an external device callback.
export function readRam(debug: ProcessorDebug, address: number, length: number) {
	if (!Number.isSafeInteger(address) || address < 0 || !Number.isSafeInteger(length)
		|| length < 1 || length > 256 || address + length > 2 ** 32)
		throw Error('内存地址或长度无效');
	const ram = debug.ram;
	if (ram && (address < ram.start || address + length > ram.start + ram.length))
		throw Error('仅可读取主 SRAM');
	return { address, bytes: Array.from({ length }, (_, i) => {
		const value = debug.peek(address + i);
		if (!Number.isInteger(value) || value < 0 || value > 255) throw Error('内存不可读');
		return value;
	}) };
}

// Only the host clock advances. The selected core determines the breakpoint,
// not which processors, peripherals or wires share the next settled boundary.
export function advanceInstructions(cpu: TimedChip | undefined, advance: (end: number) => void,
	target?: { address: number; maxSteps: number }, core = 0) {
	const debug = cpu?.debug;
	if (!cpu || !debug || (target && !debug.pc))
		throw Error(target ? '运行至地址需要可调试主控' : '单步需要可调试主控');
	checkCore(debug, core);
	if (target && (!Number.isInteger(target.address) || target.address < 0 || target.address > 0xffffffff
		|| target.address % (debug.pcAlignment ?? 1) !== 0
		|| !Number.isInteger(target.maxSteps) || target.maxSteps < 1 || target.maxSteps > 100_000))
		throw Error('地址或单步预算无效');

	const before = debug.retired(core);
	const limit = target ? target.maxSteps : 1;
	const atTarget = () => {
		if (!target || debug.pc?.(core) !== target.address) return false;
		const state = debug.state?.(core);
		return state !== 'held' && state !== 'reset';
	};
	let steps = 0;
	while (!atTarget() && steps < limit) {
		const end = Math.min(debug.nextInstruction(core), cpu.next ?? Infinity);
		if (!Number.isSafeInteger(end) || end <= cpu.cycles()) throw Error('调试时钟无法推进');
		advance(end);
		steps++;
	}
	return { reached: atTarget(), steps, executed: debug.retired(core) - before };
}
