import type { ProcessorDebug } from '../port.ts';
import type { EspChip } from './c3-image.ts';

export interface EspDebugExports {
	debug_count(core: number): number;
	debug_reg(core: number, index: number): number;
	debug_state(core: number): number;
	debug_peek(address: number): number;
}

const states = ['ready', 'waiting', 'reset', 'held'] as const;
const rv = ['MSTATUS', 'MTVEC', 'MEPC', 'MCAUSE', 'MTVAL', 'MIE'];
const lx = ['PS', 'WINDOWBASE', 'WINDOWSTART', 'SAR', 'CCOUNT', 'EXCCAUSE', 'EXCVADDR', 'INTENABLE', 'INTERRUPT'];

// Keep the getter, never a Wasm export: free() must invalidate retained views.
type Layout = { xtensa: boolean; cores: number; ram: { start: number; length: number } };

export function espDebug(chip: EspChip | Layout, active: () => EspDebugExports, cycles: () => number): ProcessorDebug {
	const custom = typeof chip === 'object' ? chip : undefined;
	const xtensa = custom?.xtensa ?? (chip === 'S3');
	const coreCount = custom?.cores ?? (xtensa ? 2 : 1);
	const ram = custom?.ram ?? (xtensa ? { start: 0x3fc88000, length: 0x78000 } : { start: 0x3fc80000, length: 0x60000 });
	const names = ['PC', ...Array.from({ length: xtensa ? 16 : 32 }, (_, i) => (xtensa ? 'A' : 'X') + i), ...(xtensa ? lx : rv)];
	function index(core = 0) {
		if (!Number.isInteger(core) || core < 0 || core >= coreCount) throw Error('无效的 ESP 核编号');
		return core;
	}
	return {
		coreCount, ram, pcAlignment: xtensa ? 1 : 2,
		state: core => states[active().debug_state(index(core))],
		pc: core => active().debug_reg(index(core), 0) >>> 0,
		retired: core => active().debug_count(index(core)),
		nextInstruction: () => cycles() + 1,
		registers: core => {
			const i = index(core);
			const cpu = active();
			const word = (n: number) => cpu.debug_reg(i, n) >>> 0;
			const regs: Record<string, number> = Object.fromEntries(names.map((name, n) => [name, word(n)]));
			regs.SP = xtensa ? regs.A1 : regs.X2;
			if (custom) return regs;
			regs['GPIO.OUT'] = word(64);
			regs['GPIO.ENABLE'] = word(65);
			if (xtensa) {
				regs['GPIO.OUT1'] = word(66);
				regs['GPIO.ENABLE1'] = word(67);
			}
			return regs;
		},
		peek: address => {
			if (!Number.isInteger(address) || address < ram.start || address >= ram.start + ram.length)
				throw Error('仅可读取内部 DRAM');
			return active().debug_peek(address);
		},
	};
}
