import type { Simulation } from './session.ts';
import { inspectCore, readRam } from '../../core/runtime/debug.ts';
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
	const target = targets.get(processor.binding.part.profile);
	const primary = inspectCore(debug);
	const cores = debug.coreCount && debug.coreCount > 1
		? Array.from({ length: debug.coreCount }, (_, core) => core ? inspectCore(debug, core) : primary)
		: undefined;
	const names = new Map([...target.terminals].map(([name, io]) => [io, name]));
	const pins = [...processor.ports].map(([io, pad]) => ({ io, name: names.get(io) ?? `IO${io}`, ...pad }));
	let memory;
	if (address !== undefined && Number.isSafeInteger(address) && address >= 0 && address <= 0xFFFFFFF0) {
		try {
			memory = readRam(debug, address, 16);
		}
		catch { /* The chip owns its SRAM ranges. Never substitute a peripheral read. */ }
	}
	return { ...primary, cores, architecture: target.architecture, pcAlignment: debug.pcAlignment, ram: debug.ram,
		us: cpu.cycles() / cpu.cycles_per_us(), pins, memory, requestedAddress: address };
}
