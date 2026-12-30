import type { PadDrive, PinConfiguration, PinPort } from '../../port.ts';

// STM32 GPIOx_CRL/H, IDR, ODR and write-only BSRR/BRR. No external devices.
// Only this layer knows that a peripheral may override the GPIO output latch.
export class F103Pins implements PinPort {
	private config = new Uint32Array(14).fill(0x44444444);
	private input = new Uint16Array(7);
	private output = new Uint16Array(7);
	clock = 0;
	mapr = 0;
	alternate = new Map<number, () => boolean>();

	get scl() { return this.mapr & 2 ? 24 : 22; }
	get sda() { return this.scl + 1; }
	level(io: number) { return !!(this.input[io >> 4] & (1 << (io & 15))); }

	receive(levels: ReadonlyMap<number, boolean>) {
		for (const [io, high] of levels) {
			const mask = 1 << (io & 15);
			const port = io >> 4;
			this.input[port] = high ? this.input[port] | mask : this.input[port] & ~mask;
		}
	}

	read(port: number, offset: number) {
		switch (offset) {
			case 0: case 4: return this.config[2 * port + offset / 4];
			case 8: return this.input[port];
			case 12: return this.output[port];
			default: throw Error('GPIO 寄存器不可读');
		}
	}

	write(port: number, offset: number, value: number) {
		if (!(this.clock & (4 << port))) return;
		switch (offset) {
			case 0: case 4:
				this.config[2 * port + offset / 4] = value;
				break;
			case 12: this.output[port] = value; break;
			case 16: this.output[port] = (this.output[port] & ~(value >>> 16)) | value; break;
			case 20: this.output[port] &= ~value; break;
			default: throw Error('GPIO 寄存器不可写');
		}
	}

	private mode(io: number) { return (this.config[io >> 3] >>> (4 * (io & 7))) & 15; }

	pinConfiguration(io: number): PinConfiguration {
		const code = this.mode(io);
		if (!(code & 3)) return { mode: code === 0 ? 'analog' : 'input' };
		const type = code & 4 ? 'open-drain' : 'push-pull';
		if (!(code & 8)) return { mode: 'output', type };
		const signal = this.alternate.has(io) ? (io === this.scl ? 'I²C1 SCL' : 'I²C1 SDA') : undefined;
		return { mode: 'alternate', type, function: signal };
	}

	pad(io: number): PadDrive {
		const code = this.mode(io);
		const output = !!(code & 3);
		const latch = !!(this.output[io >> 4] & (1 << (io & 15)));
		const alt = output && !!(code & 8);
		const drive = alt ? this.alternate.get(io)?.() : latch;
		const active = output && drive !== undefined;
		return {
			high: active && !(code & 4) && !!drive, low: active && !drive,
			pullUp: code === 8 && latch, pullDown: code === 8 && !latch,
		};
	}
}
