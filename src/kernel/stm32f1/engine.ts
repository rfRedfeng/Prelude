import type { PadDrive, ProcessorEngine, TimedChip } from '../port.ts';
import { event } from '../port.ts';
import { target } from './target.ts';

// Only the pinned, low-level bindings. No RAM write, fault skip or I2C injection API.
interface Core {
	init: () => void;
	rustcpu_init: (sp: number, pc: number, flash: number, ram: number) => void;
	rustcpu_load: (image: Uint8Array, base: number) => void;
	rustcpu_run: (count: number) => number;
	rustcpu_fault: () => Uint32Array;
	rustcpu_regs: () => Uint32Array;
	rustcpu_write_tap: (enable: boolean) => void;
	rustcpu_take_writes: () => Uint32Array;
	process_batch: (count: number) => number;
	periph_read: (address: number, width: number) => number;
	gpio_set_input: (port: number, pin: number, high: boolean) => void;
	gpio_take_pin_events: () => Uint32Array;
}
const gpioA = 0x40010800;
const apb2enr = 0x40021018;

function boot(w: Core | undefined, image: Uint8Array): TimedChip {
	if (!w) throw Error('STM32 Wasm 实例缺失');
	const vector = new DataView(image.buffer, image.byteOffset, image.byteLength);
	w.init();
	w.rustcpu_init(vector.getUint32(0, true), vector.getUint32(4, true), 65536, 20480);
	w.rustcpu_load(image, 0x08000000);
	w.rustcpu_write_tap(true);
	let now = 0;
	let enabled = 0;
	const input = new Map<number, boolean>();
	function fault(reason: string): never {
		if (!w) throw Error('实例已释放');
		throw Error('STM32F103C8 PC=0x' + w.rustcpu_regs()[15].toString(16) + ' · ' + reason);
	}
	function pad(io: number): PadDrive {
		if (!w) throw Error('实例已释放');
		const port = io >> 4;
		const pin = io & 15;
		const base = gpioA + port * 0x400;
		const mode = enabled & (4 << port) ? (w.periph_read(base + (pin < 8 ? 0 : 4), 4) >>> (4 * (pin % 8))) & 15 : 4;
		const high = !!(w.periph_read(base + 12, 4) & (1 << pin));
		const output = !!(mode & 3);
		if (output && (mode & 8))
			fault('当前 GPIO 内核未接入复用输出');
		return {
			high: output && !(mode & 4) && high, low: output && !high,
			pullUp: mode === 8 && high, pullDown: mode === 8 && !high,
		};
	}
	return {
		pad,
		receive(levels) {
			if (!w) throw Error('实例已释放');
			for (const [io, high] of levels) {
				if (input.get(io) === high) continue;
				w.gpio_set_input(io >> 4, io & 15, high);
				input.set(io, high);
			}
		},
		cycles: () => now,
		// Functional clock only. One scheduling tick per instruction, not cycle-accurate.
		cycles_per_us: () => 8,
		uart: () => '',
		free() { w = undefined; input.clear(); },
		run(until) {
			if (!w || !Number.isSafeInteger(until) || until < now)
				throw Error('实例已释放或截止时间无效');
			while (now < until) {
				const n = w.rustcpu_run(1);
				if (n !== 1 || w.rustcpu_fault().length)
					fault('指令执行失败或越过调度边界');
				now++;
				if (w.process_batch(1) & 0xc0000000)
					fault('未支持的中断或重置');
				const writes = w.rustcpu_take_writes();
				let dirty = false;
				for (let i = 0; i < writes.length; i += 3) {
					const address = writes[i];
					if (address === apb2enr) {
						enabled = w.periph_read(apb2enr, 4);
						dirty = true;
					}
					else if (address >= gpioA && address < gpioA + 0x1000 && (address - gpioA) % 0x400 < 0x18) {
						dirty = true;
					}
					else if (address < 0x20000000 || address >= 0x20005000) {
						fault('当前引擎不支持写入 0x' + address.toString(16));
					}
				}
				if (dirty) {
					w.gpio_take_pin_events();
					return event.pads;
				}
			}
			return 0;
		},
	};
}

export function stm32Engine(instantiate: (module: Uint8Array) => Core): ProcessorEngine {
	return {
		id: target.engine,
		supports: id => id === target.id,
		async boot(id, image, asset) {
			if (id !== target.id) throw Error('主控目标不符');
			target.inspect(image);
			return boot(instantiate(await asset('stm32f1.wasm')), image);
		},
	};
}
