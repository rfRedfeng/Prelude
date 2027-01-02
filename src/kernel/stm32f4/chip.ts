import type { Density } from '../stm32/parts.ts';
import type { ProcessorEngine, TimedChip } from '../port.ts';
import { event } from '../port.ts';
import { target } from './target.ts';
import { F429IO } from './io.ts';
import { ticksPerUs } from './clocks.ts';
import { PID_BASE, PID_OPEN, PidMailbox } from './devices/pid.ts';
import { F429Devices } from './devices.ts';

interface Core {
	memory: WebAssembly.Memory;
	buffer(): number;
	boot(n: number): void;
	boot_sized?(n: number, ram: number): void;
	run(n: number): number;
	exception(): number;
	enter(irq: number): void;
	sleeping(): number;
	reg(index: number): number;
	peek(address: number): number;
	fault_code(): number;
	fault_addr(): number;
}
const ICSR = 0xe000ed04, VTOR = 0xe000ed08, FLASH_ACR = 0x40023c00;
const faults = ['', '无效镜像', '取指越界', '访存或权限错误', '异常向量无效', '异常栈或返回错误', '未支持的指令'];
const names = ['xPSR', 'CONTROL', 'MSP', 'PSP', 'PRIMASK'];
const ceil = (n: number) => Math.ceil(n - 1e-10);

// Absolute scheduler ticks never change rate. HCLK determines how many
// instructions fit before the next bus operation, input or device deadline.
export class F429 implements TimedChip {
	private module: WebAssembly.Module;
	private image: Uint8Array;
	private core?: Core;
	private now = 0;
	private instructions = 0;
	private credit = 0;
	private io: F429IO;
	private density?: Density;
	private devices: F429Devices;
	private transfers: { kind: 'read' | 'write'; address: number; bytes: number; value: number }[] = [];
	private faultOnRead?: Error;
	private sampled?: { at: number; dirty: boolean };
	private vtor = 0x08000000;
	private acr = 0;
	private inSvc = false;
	private resets = 0;
	private powered = true;
	private pid?: PidMailbox;
	private restarts = 0;

	setPowered(on: boolean) {
		if (on === this.powered) return;
		this.powered = on;
		this.pid = undefined;
		this.transfers.length = 0;
		if (on) {
			this.io = this.newIO();
			this.io.advance(this.now);
			this.devices = new F429Devices(this.io, undefined, this.now);
			this.credit = this.acr = 0;
			this.sampled = this.faultOnRead = undefined;
			this.vtor = 0x08000000;
			this.boot();
			this.restarts++;
		}
	}
	private entries = new Map([-5, -1, 6, 7, 8, 9, 10, 23, 29, 37, 40, 18].map(i => [i, 0]));
	private output = '';

	private newIO() {
		return new F429IO(25, this.density?.family === 'F407' ? 168 : 180);
	}

	constructor(module: WebAssembly.Module, image: Uint8Array, density?: Density) {
		this.density = density;
		this.io = this.newIO();
		this.devices = new F429Devices(this.io);
		this.module = module;
		this.image = Uint8Array.from(image);
		(density?.target ?? target).inspect(this.image);
		this.boot();
	}

	private boot() {
		this.pid = undefined;
		this.inSvc = false;
		this.transfers.length = 0;
		// Never unwind through a Wasm callback or reenter the borrowed CPU.
		const bus = {
			read: (a: number, width: number, retired: number) => {
				try {
					// MMIO yields immediately after the current instruction. Sample
					// all its reads at that boundary, before any clear-on-read effect.
					if ((a >>> 0) !== VTOR && !this.sampled) {
						if (!Number.isInteger(retired) || retired < 0) throw Error('F429 CPU 缺少访存指令计数');
						const at = this.now + ceil(((retired + 1) * ticksPerUs - this.credit) / this.io.clocks.hclk);
						this.sampled = { at, dirty: this.advance(at) };
					}
					const value = this.read(a >>> 0, width);
					this.transfers.push({ kind: 'read', address: a >>> 0, bytes: width, value: value >>> 0 });
					return value;
				}
				catch (err) { this.faultOnRead = err as Error; return 0; }
			},
			write: (a: number, width: number, data: number) => {
				this.transfers.push({ kind: 'write', address: a >>> 0, bytes: width, value: data >>> 0 });
			},
		};
		const cpu = new WebAssembly.Instance(this.module, { bus }).exports as unknown as Core;
		if (this.density && !cpu.boot_sized) throw Error('F4 缺少分容量引擎');
		const ptr = cpu.buffer();
		new Uint8Array(cpu.memory.buffer, ptr, this.image.length).set(this.image);
		if (this.density) cpu.boot_sized!(this.image.length, this.density.sram);
		else cpu.boot(this.image.length);
		this.core = cpu;
		this.check(cpu);
	}

	private advance(at: number) {
		const dirty = this.devices.advance(at);
		this.io.advance(at);
		return dirty;
	}

	private read(addr: number, width: number) {
		if (addr === VTOR && width === 4) return this.vtor;
		if (this.pid && addr >= PID_BASE && addr < PID_BASE + 36 && width === 4 && !(addr & 3))
			return this.pid.read(addr - PID_BASE);
		if (addr === FLASH_ACR && width === 4) return this.acr;
		// SVC enters inside the CPU, bypassing the host's hardware IRQ stack.
		// The CPU yields at both exception boundaries. Never reenter it here.
		if (this.inSvc && addr >= ICSR && addr < ICSR + 4) {
			const shift = (addr - ICSR) * 8;
			return ((this.io.read(addr, width) & ~(511 >>> shift)) | (11 >>> shift)) >>> 0;
		}
		return (this.devices.handles(addr) ? this.devices : this.io).read(addr, width);
	}

	private write(addr: number, width: number, value: number) {
		if (addr === VTOR && width === 4) this.vtor = value;
		else if (addr === PID_BASE && width === 4 && value === PID_OPEN && !this.pid)
			this.pid = new PidMailbox();
		else if (this.pid && addr >= PID_BASE && addr < PID_BASE + 36 && width === 4 && !(addr & 3))
			this.pid.write(addr - PID_BASE, value);
		else if (addr === FLASH_ACR && width === 4) this.acr = value & 0x70f;
		else (this.devices.handles(addr) ? this.devices : this.io).write(addr, width, value);
	}

	private check(cpu: Core) {
		if (this.faultOnRead) throw this.faultOnRead;
		const code = cpu.fault_code();
		if (code) throw Error(faults[code] + ' 0x' + (cpu.fault_addr() >>> 0).toString(16));
	}

	private active() {
		if (!this.core) throw Error('实例已释放');
		return this.core;
	}

	readonly debug = {
		pcAlignment: 2,
		ram: { start: 0x20000000, length: 0x30000 },
		state: () => !this.powered ? 'held' as const : this.active().sleeping() ? 'waiting' as const : 'ready' as const,
		pc: () => this.active().reg(15) >>> 0,
		accesses: () => this.transfers.map(op => ({ ...op })),
		registers: () => {
			const cpu = this.active();
			const regs: Record<string, number> = {};
			for (let i = 0; i <= 20; i++) regs[i < 16 ? 'R' + i : names[i - 16]] = cpu.reg(i) >>> 0;
			const pid = this.pidStatus();
			if (pid) for (const [key, value] of Object.entries(pid)) regs['PID.' + key] = Number(value);
			return { ...regs, SP: regs.R13, LR: regs.R14, PC: regs.R15, IPSR: cpu.exception() & 511,
				'SCB.VTOR': this.vtor, 'FLASH.ACR': this.acr, 'IWDG.resets': this.resets, 'POWER.restarts': this.restarts, 'POWER.on': Number(this.powered),
				...this.io.snapshot(), ...this.devices.snapshot(), 'SCB.ICSR': this.read(ICSR, 4) };
		},
		peek: (addr: number) => {
			if (!Number.isInteger(addr) || addr < 0x20000000 || addr >= 0x20000000 + (this.density?.sram ?? 192 * 1024)) throw Error('仅可读取主 SRAM');
			return this.active().peek(addr);
		},
		retired: () => this.instructions,
		nextInstruction: () => this.now + ceil((ticksPerUs - this.credit) / this.io.clocks.hclk),
	};

	pidStatus() { return this.pid?.status(); }

	setInput(name: string, value: unknown) {
		if (name === 'pid') {
			if (!this.pid) throw Error('当前固件未登记 PID 调参接口，请启动支持调参的固件');
			this.pid.request(value);
			return true;
		}
		if (name !== 'temperatureC' || typeof value !== 'number') return false;
		this.devices.setAnalog(value);
		return true;
	}

	get next() { return !this.powered ? Infinity : Math.min(this.io.next, this.devices.next); }
	interruptCounts() { return Object.fromEntries(this.entries); }
	cycles() { return this.now; }
	cycles_per_us() { return ticksPerUs; }
	readonly uartObserved = true;
	uart() {
		const bytes = this.output + this.devices.uart();
		this.output = '';
		return bytes;
	}
	free() { this.core = undefined; this.pid = undefined; }
	pad(pin: number) { return this.io.pad(pin); }
	pinConfiguration(pin: number) { return this.io.pinConfiguration(pin); }
	receive(levels: ReadonlyMap<number, boolean>, volts: ReadonlyMap<number, number | null>, vdd: number) {
		this.io.receive(levels, volts, vdd);
		this.devices.capturePins(volts, vdd);
		this.devices.sample(this.now);
	}

	private count(irq: number) { this.entries.set(irq, (this.entries.get(irq) ?? 0) + 1); }

	run(until: number) {
		const cpu = this.active();
		this.transfers.length = 0;
		if (!Number.isSafeInteger(until) || until < this.now) throw Error('F429 无效截止时间');
		if (until === this.now) return 0;
		if (!this.powered) { this.now = until; return 0; }
		const limit = Math.min(until, this.next);
		if (limit <= this.now) throw Error('F429 外设时钟未推进');
		try {
			const status = cpu.exception();
			if (!(status & 0x10000) && (status & 511) !== 11) {
				const irq = this.io.takeIrq();
				if (irq !== undefined) {
					cpu.enter(irq);
					this.transfers.length = 0; // hardware lookup of VTOR
					this.check(cpu);
					this.count(irq);
				}
			}
			const rate = this.io.clocks.hclk;
			const budget = Math.min(32768, Math.floor((this.credit + (limit - this.now) * rate) / ticksPerUs + 1e-10));
			if (cpu.sleeping()) {
				this.credit = 0;
				this.now = limit;
			}
			else if (!budget) {
				this.credit += (limit - this.now) * rate;
				this.now = limit;
			}
			else {
				const before = cpu.exception() & 511;
				const ran = cpu.run(budget);
				this.check(cpu);
				if (ran < 1 || ran > budget) throw Error('CPU 未按指令预算推进');
				this.instructions += ran;
				const after = cpu.exception() & 511;
				this.inSvc = after === 11;
				if (after === 11 && before !== 11) {
					this.transfers.length = 0; // SVC also performs an implicit vector lookup
					this.count(-5);
				}
				else if (before !== after && before !== 11) this.io.complete(before - 16);
				const elapsed = ceil((ran * ticksPerUs - this.credit) / rate);
				this.credit += elapsed * rate - ran * ticksPerUs;
				this.now += elapsed;
			}
			if (this.sampled && this.sampled.at !== this.now) throw Error('F429 访存时刻与指令边界不一致');
			const changed = this.sampled ? this.sampled.dirty : this.advance(this.now);
			this.sampled = undefined;
			if (this.devices.resetRequested) {
				this.output += this.devices.uart();
				this.io = this.newIO();
				this.io.advance(this.now);
				this.devices = new F429Devices(this.io, this.devices, this.now);
				this.vtor = 0x08000000;
				this.credit = this.acr = 0;
				this.resets++;
				this.boot();
				return event.pads;
			}
			let dirty = changed;
			for (const op of this.transfers) {
				if (op.kind !== 'write') continue;
				this.write(op.address, op.bytes, op.value);
				dirty = true;
			}
			this.devices.sample(this.now);
			return dirty ? event.pads : 0;
		}
		catch (err) {
			const pc = cpu.reg(15) >>> 0;
			this.free();
			throw Error((this.density?.target.label ?? 'STM32F429') + ' PC=0x' + pc.toString(16) + ' · ' + (err as Error).message);
		}
	}
}

export const f429Engine: ProcessorEngine = {
	id: target.engine,
	supports: id => id === target.id,
	async boot(id, image, asset) {
		if (id !== target.id) throw Error('主控目标不符');
		const wasm = await asset('stm32f429.wasm');
		return new F429(await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>), image);
	},
};
