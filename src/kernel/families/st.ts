import type { ProcessorDebug, TimedChip } from '../port.ts';
import { event } from '../port.ts';
import { hasInstruction } from '../stm32f1/target.ts';
import { F103Pins } from '../stm32f1/hal/pins.ts';
import { F429IO } from '../stm32f4/io.ts';
import table from './stm32.json' with { type: 'json' };

// Generated columns: Flash KiB, main SRAM KiB, package, PA0/PA5 pad numbers,
// then the three GPIO masks. Never silently absorb a different memory layout.
export const stModels = Object.entries(table).map(([key, row]) => ({
	key, id: 'stm32' + key, f1: key.startsWith('f1'), flash: Number(row[0]) * 1024,
	bytes: Number(row[1]) * 1024, footprint: String(row[2]), pa0: String(row[3]), pa5: String(row[4]),
	mask: row.slice(5).map(Number),
}));
type Model = typeof stModels[number];

export function inspectSt(model: Model, image: Uint8Array) {
	if (image.length < 10 || image.length > model.flash) throw Error('镜像超出所选型号的主 Flash');
	const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
	const sp = view.getUint32(0, true), pc = view.getUint32(4, true);
	if (sp <= 0x20000000 || sp > 0x20000000 + model.bytes || sp % 8) throw Error('初始栈超出所选型号的主 SRAM 或未对齐');
	if (!(pc & 1) || !hasInstruction(view, pc)) throw Error('复位向量未指向有效 Thumb 指令');
}

interface Cpu {
	memory: WebAssembly.Memory;
	buffer(): number;
	boot_family(n: number, size: number, m4: number): void;
	run(n: number): number;
	reg(i: number): number;
	sleeping(): number;
	exception(): number;
	fault_code(): number;
	fault_addr(): number;
	peek(addr: number): number;
}

// Conservative common GPIO surface. Reject unsupported MMIO. The dedicated
// C8 HAL and F429 course engines still own their richer peripheral models.
export async function bootSt(model: Model, wasm: Uint8Array, image: Uint8Array): Promise<TimedChip> {
	inspectSt(model, image);
	const f1 = model.f1 ? new F103Pins() : undefined;
	const f4 = !f1 ? new F429IO() : undefined;
	const io = (f1 ?? f4)!;
	const enable = f1 ? 0x40021018 : 0x40023830;
	const gpio = f1 ? 0x40010800 : 0x40020000;
	const ram = { start: 0x20000000, length: model.bytes };
	const transfers: { kind: 'read' | 'write'; address: number; bytes: number; value: number }[] = [];
	let now = 0, retired = 0, failure: Error | undefined;
	function peripheral(a: number, value?: number): number {
		if (a === 0xe000ed08 && value === undefined) return 0x08000000;
		const offset = a - gpio, port = offset >>> 10;
		const reg = offset & 1023;
		if (a !== enable && (port >= model.mask.length || !model.mask[port] || reg > (f1 ? 20 : 24)))
			throw Error(model.id + ' 通用 GPIO 模式未建模外设 0x' + a.toString(16));
		if (f1) {
			if (a === enable) {
				if (value !== undefined) f1.clock = value;
				return f1.clock;
			}
			if (value === undefined) return f1.read(port, reg);
			f1.write(port, reg, value);
		}
		else if (value === undefined) return f4!.read(a);
		else f4!.write(a, 4, value);
		return 0;
	}
	function access(address: number, bytes: number, value?: number) {
		if (failure) return 0;
		try {
			if (bytes !== 4 || address % 4) throw Error('通用 GPIO 模式仅支持对齐的 32 位外设访问');
			const result = peripheral(address >>> 0, value);
			transfers.push({ kind: value === undefined ? 'read' : 'write', address: address >>> 0, bytes, value: (value ?? result) >>> 0 });
			return result;
		}
		catch (error) { failure = error as Error; return 0; }
	}
	const bus = {
		read: (a: number, n: number) => access(a, n),
		write: (a: number, n: number, v: number) => access(a, n, v >>> 0),
	};
	const { instance } = await WebAssembly.instantiate(Uint8Array.from(wasm), { bus });
	let core: Cpu | undefined = instance.exports as unknown as Cpu;
	const active = () => {
		if (!core) throw Error('主控已释放');
		return core;
	};
	const check = () => {
		if (failure) throw failure;
		const cpu = active();
		if (cpu.fault_code()) throw Error(model.id + ' 指令或访存错误 ' + cpu.fault_code() + ' @0x' + (cpu.fault_addr() >>> 0).toString(16));
	};
	const ptr = core.buffer();
	new Uint8Array(core.memory.buffer, ptr, image.length).set(image);
	core.boot_family(image.length, model.bytes, model.f1 ? 0 : 1);
	check();
	const debug: ProcessorDebug = {
		pcAlignment: 2, ram,
		pc: () => active().reg(15) >>> 0, nextInstruction: () => now + 1, retired: () => retired,
		state: () => active().sleeping() ? 'waiting' : 'ready',
		accesses: () => transfers.map(t => ({ ...t })),
		peek: address => {
			if (!Number.isSafeInteger(address) || address < ram.start || address >= ram.start + ram.length) throw Error('仅可查看内部 SRAM');
			return active().peek(address);
		},
		registers() {
			const cpu = active();
			const names = ['xPSR', 'CONTROL', 'MSP', 'PSP', 'PRIMASK'];
			const regs: Record<string, number> = {};
			for (let i = 0; i <= 20; i++) regs[i < 16 ? 'R' + i : names[i - 16]] = cpu.reg(i) >>> 0;
			regs[f1 ? 'RCC.APB2ENR' : 'RCC.AHB1ENR'] = peripheral(enable);
			const offsets = f1 ? ['CRL', 'CRH', 'IDR', 'ODR'] : ['MODER', 'OTYPER', 'OSPEEDR', 'PUPDR', 'IDR', 'ODR'];
			for (const [port, mask] of model.mask.entries()) if (mask)
				offsets.forEach((name, i) => { regs['GPIO' + 'ABC'[port] + '.' + name] = peripheral(gpio + port * 1024 + i * 4); });
			return { ...regs, SP: regs.R13, PC: regs.R15, LR: regs.R14, IPSR: cpu.exception() & 511 };
		},
	};
	return {
		debug, cycles: () => now, cycles_per_us: () => f1 ? 8 : 16,
		pad: index => io.pad(index), pinConfiguration: index => io.pinConfiguration(index),
		receive(levels, volts, vdd) { if (f1) f1.receive(levels); else f4!.receive(levels, volts, vdd); },
		uart: () => '', free: () => { core = undefined; },
		run(until) {
			if (!Number.isSafeInteger(until) || until < now) throw Error('无效截止时间');
			if (until === now) return 0;
			const cpu = active();
			transfers.length = 0;
			if (cpu.sleeping()) { now = until; return 0; }
			const budget = Math.min(4096, until - now);
			const done = cpu.run(budget);
			check();
			if (done < 1 || done > budget) throw Error('指令执行越界');
			retired += done;
			now += done;
			return transfers.some(t => t.kind === 'write') ? event.pads : 0;
		},
	};
}
