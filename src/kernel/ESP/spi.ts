import type { PinConfiguration } from '../port.ts';
export interface SpiExports {
	memory: WebAssembly.Memory;
	buffer(n: number): number;
	spi_begin?(): number;
	spi_end?(n: number): void;
}

// SPI2 full-duplex mode 0. The SoC owns descriptor traversal, IRQs and FIFO.
// The solver owns every sampled MISO bit, including disconnected inputs.
export class SpiMaster {
	next = Infinity;
	private outputs = new Map<number, number>();
	private tx = new Uint8Array();
	private rx = new Uint8Array();
	private miso = -1;
	private sample = false;
	private half = 1;
	private edge = 0;
	private bits = 0;
	private readonly cpu: SpiExports;
	private readonly mhz: number;
	constructor(cpu: SpiExports, mhz: number) { this.cpu = cpu; this.mhz = mhz; }

	receive(levels: ReadonlyMap<number, boolean>) {
		this.sample = levels.get(this.miso) ?? true;
	}

	configuration(pin: number): PinConfiguration | undefined {
		const role = this.outputs.get(pin);
		const signal = role !== undefined ? ['SCK', 'MOSI', 'CS'][role] : pin === this.miso ? 'MISO' : undefined;
		if (signal) return { mode: 'alternate', function: 'SPI2 ' + signal };
	}

	pad(pin: number) {
		const role = this.outputs.get(pin);
		if (pin === this.miso && role === undefined) return { high: false, low: false, pullUp: false, pullDown: false };
		if (role === undefined) return;
		const bit = Math.max(0, (this.edge - 1) >> 1);
		const high = role === 0 ? this.edge > 0 && !(this.edge & 1)
			: role === 1 ? !!(this.tx[bit >> 3] & (128 >> (bit & 7))) : this.edge === 0;
		return { high, low: !high, pullUp: false, pullDown: false };
	}

	update(now: number, flags: number) {
		const cpu = this.cpu;
		if (this.next === Infinity) {
			if (!(flags & 8)) return false;
			const size = cpu.spi_begin?.();
			if (!size) {
				// A later pad event may hand these terminals back to GPIO.
				const held = this.outputs.size > 0 || this.miso !== -1;
				this.outputs.clear();
				this.miso = -1;
				return held;
			}
			const ptr = cpu.buffer(0);
			const view = new DataView(cpu.memory.buffer, ptr, size);
			const word = (offset: number) => view.getUint32(offset, true);
			const user = word(32);
			if ((user >>> 29) || !(user & 1) || user & (1 << 9) || word(44) & (1 << 29))
				throw Error('SPI2 当前仅支持模式 0 全双工数据传输，不支持独立命令、地址或空周期');
			this.outputs.clear();
			for (let role = 0; role < 3; role++) {
				const mask = view.getBigUint64(role * 8, true);
				for (let pin = 0; pin < 64; pin++)
					if (mask & (1n << BigInt(pin))) this.outputs.set(pin, role);
			}
			this.miso = word(24);
			this.rx = new Uint8Array(word(28));
			this.tx = new Uint8Array(cpu.memory.buffer, ptr + 48, size - 48).slice();
			this.bits = (word(36) & 0x3ffff) + 1;
			const clk = word(40);
			const div = clk >>> 31 ? 1 : (1 + ((clk >>> 18) & 15)) * (1 + ((clk >>> 12) & 63));
			this.half = Math.max(1, Math.round(this.mhz * div / 160));
			this.edge = 0;
			this.next = now + this.half;
			return true;
		}
		if (now < this.next) return false;
		if (this.edge === 2 * this.bits + 1) {
			const ptr = cpu.buffer(this.rx.length);
			new Uint8Array(cpu.memory.buffer, ptr, this.rx.length).set(this.rx);
			cpu.spi_end!(this.rx.length);
			this.edge = 0;
			this.next = Infinity;
			return true;
		}
		if (this.edge & 1) {
			const bit = this.edge >> 1;
			if (this.sample && bit < 8 * this.rx.length) this.rx[bit >> 3] |= 128 >> (bit & 7);
		}
		this.edge++;
		this.next = now + this.half;
		return true;
	}
}
