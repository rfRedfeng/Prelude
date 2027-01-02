import { SpiMaster } from './spi.ts';
import type { EspDebugExports } from './debug.ts';
import { espDebug } from './debug.ts';
import type { EspChip } from './c3-image.ts';
import type { PinConfiguration, ProcessorDebug, TimedChip } from '../port.ts';
import { checkImage } from './c3-image.ts';
import { Master } from './i2c-master.ts';
import { event } from '../port.ts';
import { UartWire } from '../../core/devices/uart-wire.ts';

export interface Registers {
	reg: (offset: number) => number;
	tx: () => number;
	rx: (value: number) => boolean;
	command_done: (slot: number) => void;
	finish: (status: number) => void;
}

interface Exports extends Registers, Partial<EspDebugExports> {
	memory: WebAssembly.Memory;
	buffer: (size: number) => number;
	load: (flashMiB: number) => number;
	flash_image?: () => number;
	now: () => number;
	run: (target: number) => number;
	tick_one?: () => number;
	console: () => number;
	uart1_baud: () => number;
	uart1_input_pin: () => number;
	uart1_shift: () => number;
	uart1_sample: (byte: number) => void;
	route: (signal: number) => number;
	pad: (io: number) => number;
	levels: (mask: number, levels: number, bank: number) => void;
}

const platforms = { C3: { mhz: 160, sda: 54 }, S3: { mhz: 240, sda: 90 } };
const mmio = { start: 1, reset: 2, clear: 4, unsupportedI2c: 32 };
const uart1 = { tx: 64, config: 128, resetTx: 256, resetRx: 512 };
export class EspProcessor implements TimedChip {
	private platform: { mhz: number; sda: number };
	readonly i2c: Master;
	readonly debug?: ProcessorDebug;
	private serial: UartWire;
	private spi: SpiMaster;
	private baud = 0;
	private rxPin = -1;
	private rxLevel?: boolean;
	tickOne?: () => number;
	private exports?: Exports;
	private get io() {
		if (!this.exports)
			throw new Error('ESP 处理器已释放');
		return this.exports;
	}

	private decoder = new TextDecoder();
	private constructor(io: Exports, chip: EspChip) {
		this.platform = platforms[chip];
		this.spi = new SpiMaster(io, this.platform.mhz);
		this.exports = io;
		this.i2c = new Master(io, this.platform.mhz);
		// The hardware FIFO stays in the chip. This holds just the byte
		// currently being shifted out onto the physical TX pin(s).
		this.serial = new UartWire(this.platform.mhz, 115200, byte => this.io.uart1_sample(byte), 1);
		this.tickOne = io.tick_one;
		if (io.debug_reg && io.debug_peek && io.debug_state && io.debug_count)
			this.debug = espDebug(chip, () => this.io as EspDebugExports, () => this.cycles());
	}

	coldBoot?: (flash?: Uint8Array) => EspProcessor;
	static async boot(chip: EspChip, wasm: Uint8Array, rom: Uint8Array, image: Uint8Array) {
		checkImage(image, chip);
		const card = Math.max(2, 2 ** (image[3] >> 4), 2 ** Math.ceil(Math.log2(image.length / 1048576)));
		if (card > 16)
			throw new Error('ESP Flash 容量超出 16 MiB');
		// Returning slot zero selects the upstream interpreter. Never compile
		// runtime-generated code in the editor or rely on a host JIT service.
		const imports = { env: { host_jit_compile: () => 0, host_jit_release: () => undefined } };
		const module = await WebAssembly.compile(Uint8Array.from(wasm));
		return EspProcessor.start(module, imports, chip, rom, image, card);
	}

	private static start(module: WebAssembly.Module, imports: WebAssembly.Imports, chip: EspChip, rom: Uint8Array, image: Uint8Array, card: number) {
		const instance = new WebAssembly.Instance(module, imports);
		const cpu = new EspProcessor(instance.exports as unknown as Exports, chip);
		cpu.coldBoot = flash => EspProcessor.start(module, imports, chip, rom, flash ?? image, card);
		try {
			for (const [data, size] of [[rom, card], [image, 0]] as const) {
				const ptr = cpu.io.buffer(data.length);
				new Uint8Array(cpu.io.memory.buffer, ptr, data.length).set(data);
				const err = cpu.io.load(size);
				if (err)
					throw new Error(cpu.take(err));
			}
			return cpu;
		}
		catch (error) {
			cpu.free();
			throw error;
		}
	}

	private take(size: number) {
		if (!size)
			return '';
		const ptr = this.io.buffer(0);
		return this.decoder.decode(new Uint8Array(this.io.memory.buffer, ptr, size), { stream: true });
	}

	run(target: number) { return this.io.run(target); }
	get next() { return Math.min(this.i2c.next, this.serial.next, this.spi.next); }
	get fault() { return this.baud < 0 ? 'UART1 仅支持非反相、无回环的 8N1 格式' : this.i2c.lastFault; }

	receive(levels: ReadonlyMap<number, boolean>, volts: ReadonlyMap<number, number | null>, vdd: number) {
		this.spi.receive(levels);
		let mask = 0;
		let bits = 0;
		let upper = 0;
		let high = 0;
		for (const [pin, value] of levels) {
			if (pin < 32) {
				mask |= 1 << pin;
				if (value)
					bits |= 1 << pin;
			}
			else {
				upper |= 1 << (pin - 32);
				if (value)
					high |= 1 << (pin - 32);
			}
		}
		this.io.levels(mask, bits, 0);
		if (upper)
			this.io.levels(upper, high, 1);
		this.i2c.sda = !!levels.get(this.io.route(this.platform.sda));
		this.i2c.scl = !!levels.get(this.io.route(this.platform.sda - 1));
		if (this.rxPin >= 0) {
			const input = volts.get(this.rxPin);
			this.rxLevel = input == null || !(vdd > 0) ? undefined : input >= vdd * 0.75 ? true : input <= vdd * 0.25 ? false : undefined;
			// Settle may precede update() at the same cycle. Observe the
			// latest voltage without consuming the TX edge due there.
			const errors = this.serial.errors;
			this.serial.observe(this.io.now(), this.rxLevel);
			if (this.serial.errors !== errors)
				this.io.uart1_sample(-1);
		}
	}

	private updateUart(now: number, flags: number) {
		const wire = this.serial;
		const before = wire.high;
		if (flags & uart1.config) {
			this.baud = this.io.uart1_baud();
			if (this.baud <= 0 || flags & uart1.resetTx)
				wire.reset();
			if (this.baud > 0)
				wire.setBaud(this.baud);
		}
		if (flags & (uart1.config | event.pads)) {
			const pin = this.baud > 0 ? this.io.uart1_input_pin() : -1;
			if (this.rxPin !== pin || flags & uart1.resetRx) {
				wire.resetRx();
				this.rxPin = pin;
				this.rxLevel = undefined;
			}
		}
		if (this.baud < 0 && flags & uart1.tx)
			throw new Error(this.fault);
		if (this.baud > 0) {
			const active = wire.pending;
			const errors = wire.errors;
			if (now === wire.next)
				wire.update(now, this.rxLevel);
			if (wire.errors !== errors)
				this.io.uart1_sample(-1);
			// Complete the previous stop bit before TX_DONE or the next
			// start bit. A disconnected pin still consumes transmitter time.
			if (!wire.pending && (active || flags & (uart1.tx | uart1.config))) {
				const byte = this.io.uart1_shift();
				if (byte >= 0)
					wire.send([byte], now);
			}
		}
		return !!(flags & uart1.config) || wire.high !== before;
	}

	update(now: number, flags: number) {
		if (flags & mmio.unsupportedI2c)
			throw new Error('当前只支持硬件 I²C0，请检查固件的控制器选择');
		const master = this.i2c;
		if (flags & mmio.reset)
			master.reset();
		const command = flags & (mmio.start | mmio.clear);
		if (command)
			master.start(!!(flags & mmio.clear));
		let changed = !!(flags & mmio.reset);
		if (command || now === master.next || (master.waitScl && master.scl)) {
			const { sclLow, sdaLow } = master;
			master.step(now);
			changed ||= sclLow !== master.sclLow || sdaLow !== master.sdaLow;
		}
		const spiChanged = this.spi.update(now, flags);
		return this.updateUart(now, flags) || changed || spiChanged;
	}

	pinConfiguration(pin: number): PinConfiguration | undefined {
		const spi = this.spi.configuration(pin);
		if (spi) return spi;
		const mode = this.io.pad(pin) & 7;
		if (mode === 3 || mode === 4)
			return { mode: 'alternate', type: 'open-drain', function: mode === 3 ? 'I²C SDA' : 'I²C SCL' };
		if (mode === 5) return { mode: 'alternate', function: 'UART1 TX' };
		if (mode === 1 || mode === 2) return { mode: 'output' };
		// The engine reports the same code for an input and a released drain.
		return undefined;
	}

	pad(pin: number) {
		const drive = this.spi.pad(pin);
		if (drive) return drive;
		const cfg = this.io.pad(pin);
		const mode = cfg & 7;
		const tx = mode === 5 && this.baud > 0;
		const low = mode === 1 || (mode === 3 && this.i2c.sdaLow) || (mode === 4 && this.i2c.sclLow) || (tx && !this.serial.high);
		return { high: mode === 2 || (tx && this.serial.high), low, pullUp: !!(cfg & 256), pullDown: !!(cfg & 128) };
	}

	uart() { return this.take(this.io.console()); }
	flashSnapshot() {
		const io = this.exports;
		if (!io?.flash_image) return;
		const size = io.flash_image();
		if (!size) return;
		// The shared Wasm buffer is reused by console() and may grow on export.
		const ptr = io.buffer(0);
		return new Uint8Array(io.memory.buffer, ptr, size).slice();
	}
	cycles() { return this.io.now(); }
	cycles_per_us() { return this.platform.mhz; }
	// A stale editor callback may retain a stopped session. Any one Wasm
	// function (including the I²C register accessors) keeps its memory alive.
	free() {
		this.i2c.dispose();
		this.serial.reset();
		this.tickOne = undefined;
		this.exports = undefined;
	}
}
