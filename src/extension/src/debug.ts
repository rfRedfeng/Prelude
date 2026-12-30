import type { Simulation } from './session.ts';
import { describeEngine } from '../../kernel/sdk.ts';
import { targets } from './firmware.ts';

export function debugEnabled(profile: string) {
	try {
		const capabilities = describeEngine(targets.get(profile).engine)?.capabilities;
		return !!capabilities?.includes('debug.step') && capabilities.includes('debug.registers');
	}
	catch { return false; }
}

// Read the active instance only. No stepping, MMIO reads or firmware bytes.
export function debugState(sim: Simulation, uid: string, address?: number) {
	const processor = sim.processors?.find(p => p.binding.part.uid === uid);
	const debug = processor?.cpu.debug;
	if (!processor || !debug)
		return;
	const cpu = processor.cpu;
	const registers = debug.registers();
	const names = new Map([...targets.get(processor.binding.part.profile).terminals].map(([name, io]) => [io, name]));
	const pins = [...processor.ports].map(([io, pad]) => ({ io, name: names.get(io) ?? `IO${io}`, ...pad }));
	let memory;
	if (address !== undefined && Number.isSafeInteger(address) && address >= 0 && address <= 0xFFFFFFF0) {
		try {
			const bytes = Array.from({ length: 16 }, (_, i) => debug.peek(address + i));
			memory = { address, bytes };
		}
		catch { /* The chip owns its SRAM ranges. Never substitute a peripheral read. */ }
	}
	return { pc: debug.pc?.() ?? registers.PC, retired: debug.retired(), registers, accesses: debug.accesses?.() ?? [], us: cpu.cycles() / cpu.cycles_per_us(), pins, memory, requestedAddress: address };
}
