import type { Density } from '../../stm32/parts.ts';
import type { ProcessorDebug, ProcessorEngine, TimedChip } from '../../port.ts';
import { event } from '../../port.ts';
import { FLASH, hasInstruction, target } from '../target.ts';
import { F103Pins } from './pins.ts';
import { I2cMaster } from './i2c.ts';

interface Core {
	memory: WebAssembly.Memory;
	buffer: () => number;
	boot_sized?: (n: number, flash: number, ram: number) => void;
	boot: (n: number) => void;
	run: (n: number) => number;
	exception: () => number;
	enter: (irq: number) => void;
	pc: () => number;
	debug_reg?: (i: number) => number;
	debug_count?: () => number;
	debug_state?: () => number;
	debug_peek?: (address: number) => number;
}
const GPIOA = 0x40010800, MAPR = 0x40010004, APB2 = 0x40021018, APB1 = 0x4002101c;
const I2C1 = 0x40005400;
const SYSTICK = 0xe000e010, VTOR = 0xe000ed08, ISER = 0xe000e100, ICER = 0xe000e180;
const EV = 31, ER = 32;
export { ER as i2cErrorIrq };

// All register semantics and IRQ scheduling live inside the chip. The only
// electrical interface is PinPort. No access to the board, netlist or peers.
export class F103 implements TimedChip {
	private core?: Core;
	debug?: ProcessorDebug;
	private transfers?: { kind: 'read' | 'write'; address: number; bytes: number; value: number }[];
	private readonly image: DataView;
	private busFault?: Error;
	readonly pins = new F103Pins();
	private bus = new I2cMaster(line => this.pins.level(this.pins[line]));
	private now = 0;
	private changed = false;
	private registers = new Map<number, number>([[0x40021000, 0x83], [VTOR, FLASH]]);
	private interrupt = new Uint32Array(2);
	private tick = Infinity;
	private pending = false;
	readonly entries = new Map<number, number>();
	private constructor(image: Uint8Array) {
		this.image = new DataView(image.buffer, image.byteOffset, image.byteLength);
	}

	interruptCounts() {
		return Object.fromEntries([-1, EV, ER].map(irq => [irq, this.entries.get(irq) ?? 0]));
	}

	private route() {
		this.pins.alternate.clear();
		if ((this.bus.cr1 & 1) && (this.value(APB1) & (1 << 21))) {
			this.pins.alternate.set(this.pins.scl, () => !this.bus.sclLow);
			this.pins.alternate.set(this.pins.sda, () => !this.bus.sdaLow);
		}
		this.changed = true;
	}

	static async create(wasm: Uint8Array, image: Uint8Array, density?: Density) {
		const flash = Uint8Array.from(image);
		(density?.target ?? target).inspect(flash);
		const module = await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>);
		return F103.start(module, flash, density);
	}

	coldBoot?: () => F103;
	private static start(module: WebAssembly.Module, flash: Uint8Array, density?: Density) {
		const chip = new F103(flash);
		chip.coldBoot = () => F103.start(module, flash, density);
		// MMIO stops the interpreter after the current instruction. Let its
		// Rust borrow unwind normally before reporting a peripheral fault.
		function access(a: number, n: number, v?: number) {
			if (chip.busFault) return 0;
			try {
				const result = chip.access(a >>> 0, n, v);
				chip.transfers?.push({ kind: v === undefined ? 'read' : 'write', address: a >>> 0, bytes: n, value: (v ?? result) >>> 0 });
				return result;
			}
			catch (error) {
				chip.busFault = error instanceof Error ? error : Error(String(error));
				return 0;
			}
		}
		const instance = new WebAssembly.Instance(module, { bus: {
			read: access,
			write: (a: number, n: number, v: number) => access(a, n, v >>> 0),
		} });
		const core = chip.core = instance.exports as unknown as Core;
		if (density && !core.boot_sized) throw Error('F103 缺少分容量引擎');
		new Uint8Array(core.memory.buffer, core.buffer(), flash.length).set(flash);
		if (density) core.boot_sized!(flash.length, density.target.limit, density.sram);
		else core.boot(flash.length);
		if (core.debug_reg && core.debug_count && core.debug_state && core.debug_peek)
			chip.debug = chip.createDebug();
		return chip;
	}

	private createDebug(): ProcessorDebug {
		const active = () => {
			if (!this.core) throw Error('实例已释放');
			return this.core as Required<Core>;
		};
		const ram = { start: 0x20000000, length: 20 * 1024 };
		const names = ['xPSR', 'CONTROL', 'MSP', 'PSP', 'PRIMASK'];
		return {
			pcAlignment: 2, ram,
			pc: () => active().debug_reg(15) >>> 0,
			retired: () => active().debug_count(),
			nextInstruction: () => this.now + 1,
			state: () => active().debug_state() ? 'waiting' : 'ready',
			peek: address => {
				if (!Number.isInteger(address) || address < ram.start || address >= ram.start + ram.length)
					throw Error('仅可读取主 SRAM');
				return active().debug_peek(address);
			},
			accesses: () => (this.transfers ?? []).map(op => ({ ...op })),
			registers: () => {
				const cpu = active();
				const regs: Record<string, number> = {};
				for (let i = 0; i <= 20; i++) regs[i < 16 ? 'R' + i : names[i - 16]] = cpu.debug_reg(i) >>> 0;
				for (const [port, name] of ['GPIOA', 'GPIOB', 'GPIOC', 'GPIOD'].entries()) {
					for (const [i, key] of ['CRL', 'CRH', 'IDR', 'ODR'].entries())
						regs[name + '.' + key] = this.pins.read(port, 4 * i);
				}
				// Reading SR1 then SR2 via the guest bus would clear ADDR.
				return { ...regs, PC: regs.R15, SP: regs.R13, LR: regs.R14, IPSR: cpu.exception() & 511,
					'SCB.VTOR': this.value(VTOR), 'AFIO.MAPR': this.pins.mapr, 'RCC.APB1ENR': this.value(APB1),
					'RCC.APB2ENR': this.value(APB2), 'SysTick.CTRL': this.value(SYSTICK), 'SysTick.LOAD': this.value(SYSTICK + 4),
					'I2C1.CR1': this.bus.cr1, 'I2C1.CR2': this.bus.cr2, 'I2C1.SR1': this.bus.sr1,
					'I2C1.SR2': this.bus.sr2, 'I2C1.CCR': this.bus.ccr, 'I2C1.TRISE': this.bus.rise };
			},
		};
	}

	private value(a: number) { return this.registers.get(a) ?? 0; }
	private valid(a: number) {
		return (a >= 0x40021000 && a <= 0x40021024) || a === MAPR || a === 0x40022000
			|| (a >= SYSTICK && a <= SYSTICK + 8) || (a >= 0xe000e400 && a <= 0xe000e43c)
			|| [VTOR, 0xe000ed0c, 0xe000ed18, 0xe000ed1c, 0xe000ed20].includes(a);
	}
	private access(address: number, width: number, value?: number) {
		const a = (address & ~3) >>> 0;
		const shift = (address & 3) * 8;
		const mask = width === 4 ? 0xffffffff : (1 << (width * 8)) - 1;
		const read = value === undefined;
		const result = (word: number) => (word >>> shift) & mask;
		const merge = (word: number) => ((word & ~(mask << shift)) | (((value ?? 0) & mask) << shift)) >>> 0;
		if (a >= GPIOA && a < GPIOA + 7 * 0x400) {
			const port = (a - GPIOA) >> 10, off = a & 1023;
			if (read) return result(this.pins.read(port, off));
			this.pins.write(port, off, merge(off < 16 ? this.pins.read(port, off) : 0));
			this.changed = true;
			return 0;
		}
		if (a >= I2C1 && a <= I2C1 + 32) {
			if (!(this.value(APB1) & (1 << 21))) return 0;
			if (read) return result(this.bus.read(a - I2C1));
			this.bus.write(a - I2C1, merge(0));
			if (a === I2C1) this.route();
			return 0;
		}
		if ([ISER, ISER + 4, ICER, ICER + 4].includes(a)) {
			const bank = (a & 4) >> 2;
			if (read) return result(this.interrupt[bank]);
			if (a < ICER) this.interrupt[bank] |= merge(0);
			else this.interrupt[bank] &= ~merge(0);
			return 0;
		}
		if (read && a === SYSTICK + 8) {
			if (this.tick === Infinity) return 0;
			const divider = this.value(SYSTICK) & 4 ? 1 : 8;
			return result(Math.max(0, Math.ceil((this.tick - this.now) / divider) - 1));
		}
		if (!this.valid(a)) throw Error('STM32 尚未支持寄存器 0x' + address.toString(16));
		if (read) return result(this.value(a));
		const word = merge(this.value(a));
		this.registers.set(a, word);
		switch (a) {
			case APB2: this.pins.clock = word; break;
			case APB1: this.route(); break;
			case MAPR:
				if (this.pins.clock & 1) { this.pins.mapr = word; this.route(); }
				break;
			case SYSTICK: case SYSTICK + 8:
				this.tick = this.value(SYSTICK) & 1 ? this.now + this.period : Infinity;
				break;
			case 0x40021004:
				if (word & 0x3ff3) throw Error('F103 当前只支持 HSI 8 MHz 和 APB 不分频');
		}
		return 0;
	}

	private get period() { return ((this.value(SYSTICK + 4) & 0xffffff) + 1) * (this.value(SYSTICK) & 4 ? 1 : 8); }
	// PM0056 §2.3.4 and §4.4.4. The interpreter sets the Thumb bit unconditionally
	// on exception entry. Validate the actual slot before it is taken.
	private checkVector(irq: number) {
		const table = this.value(VTOR) - FLASH;
		const offset = table + (16 + irq) * 4;
		if (table < 0 || (table & 0x1ff) || offset + 4 > this.image.byteLength)
			throw Error('IRQ ' + irq + ' 向量表须在已加载的主 Flash 内并按 0x200 对齐');
		const address = this.image.getUint32(offset, true);
		if (!(address & 1) || !hasInstruction(this.image, address))
			throw Error('IRQ ' + irq + ' 向量不指向镜像内 Thumb 代码');
	}

	private raise(cpu: Core) {
		if (cpu.exception()) return;
		const irq = this.bus.errorIrq && (this.interrupt[1] & 1) ? ER
			: this.bus.eventIrq && (this.interrupt[0] & 0x80000000) ? EV
				: this.pending ? -1 : undefined;
		if (irq === undefined) return;
		this.checkVector(irq);
		if (irq === -1) this.pending = false;
		cpu.enter(irq);
		this.entries.set(irq, (this.entries.get(irq) ?? 0) + 1);
	}

	get next() { return Math.min(this.tick, this.bus.next); }
	cycles() { return this.now; }
	cycles_per_us() { return 8; }
	uart() { return ''; }
	free() { this.core = undefined; }
	pad(io: number) { return this.pins.pad(io); }
	pinConfiguration(io: number) { return this.pins.pinConfiguration(io); }
	receive(levels: ReadonlyMap<number, boolean>) { this.pins.receive(levels); }
	run(until: number) {
		const cpu = this.core;
		if (!cpu) throw Error('实例已释放');
		if (until === this.now) return 0;
		if (until < this.now || !Number.isSafeInteger(until)) throw Error('无效截止时间');
		try {
			this.transfers = undefined;
			this.raise(cpu);
			if (this.debug && until === this.now + 1) this.transfers = [];
			const n = cpu.run(Math.min(until - this.now, 4096, this.next - this.now));
			if (this.busFault) throw this.busFault;
			if (n <= 0 || n > until - this.now) throw Error('指令异常或时钟越界');
			// The Wasm backend zero-fills unused flash. Do not count it as firmware.
			if (!hasInstruction(this.image, cpu.pc())) throw Error('程序计数器超出已加载的主 Flash 代码或指令不完整');
			this.now += n;
			if (this.tick <= this.now) {
				this.pending ||= !!(this.value(SYSTICK) & 2);
				this.tick += this.period;
			}
			const dirty = this.bus.advance(this.now) || this.changed;
			this.changed = false;
			return dirty ? event.pads : 0;
		}
		catch (e) {
			let pc = '';
			try { pc = ' PC=0x' + (cpu.pc() >>> 0).toString(16); }
			catch { /* A trapped Wasm instance may no longer expose its registers. */ }
			throw Error('STM32F103' + pc + ' · ' + (e as Error).message);
		}
	}
}

export const halEngine: ProcessorEngine = {
	id: 'stm32f1.hsi8',
	supports: id => id === target.id,
	async boot(id, image, asset) {
		if (id !== target.id) throw Error('主控目标不符');
		return F103.create(await asset('stm32f103.wasm'), image);
	},
};
