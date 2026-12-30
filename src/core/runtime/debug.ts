import type { TimedChip } from '../contracts/index.ts';

// The host advances its own settled circuit and handles its own faults and
// telemetry. Both entry points stop at the same CPU/peripheral boundary.
export function advanceInstructions(cpu: TimedChip | undefined, advance: (end: number) => void,
	target?: { address: number; maxSteps: number }) {
	const debug = cpu?.debug;
	if (!cpu || !debug || (target && !debug.pc))
		throw Error(target ? '运行至地址需要单颗可调试主控' : '单步需要单颗可调试主控');
	if (target && (!Number.isInteger(target.address) || target.address < 0 || target.address > 0xffffffff
		|| !Number.isInteger(target.maxSteps) || target.maxSteps < 1 || target.maxSteps > 100_000))
		throw Error('地址或单步预算无效');

	const before = debug.retired();
	const limit = target ? target.maxSteps : 1;
	const atTarget = () => !!target && debug.pc?.() === target.address;
	let steps = 0;
	while (!atTarget() && steps < limit) {
		// A peripheral can change HCLK before the next instruction. A sleeping
		// CPU advances simulation time without retiring a fictitious instruction.
		advance(Math.min(debug.nextInstruction(), cpu.next ?? Infinity));
		steps++;
	}
	return { reached: atTarget(), steps, executed: debug.retired() - before };
}
