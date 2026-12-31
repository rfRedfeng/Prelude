import type { Registers } from './c3.ts';

// ESP32-C3/S3 IDF 5.5.6 i2c_ll.h and i2c_reg.h. A yielded delay is a deadline
// in CPU cycles. Only the scheduler advances the CPU or settles the pads.
const TIMEOUT = 1 << 8;
const NACK = 1 << 10;
const END = 1 << 3;
const COMPLETE = 1 << 7;

export class Master {
	sdaLow = false;
	sclLow = false;
	sda = true;
	scl = true;
	next = Infinity;
	lastFault = '';
	waitScl = false;
	private sequence?: Generator<number, number>;
	private registers?: Registers;
	private timedOut = false;
	private timeout = 0;
	private hold = 1;
	private low = 1;
	private high = 1;
	private sample = 1;
	private tick = 4;

	private mhz: number;
	private classic: boolean;
	constructor(io: Registers, mhz = 160, classic = false) {
		this.classic = classic;
		this.registers = io;
		this.mhz = mhz;
	}

	private get io() {
		if (!this.registers)
			throw new Error('I²C 控制器已释放');
		return this.registers;
	}

	dispose() {
		this.reset();
		this.registers = undefined;
	}

	reset() {
		this.waitScl = false;
		this.sclLow = this.sdaLow = false;
		this.next = Infinity;
		this.sequence = undefined;
	}

	start(clear = false) {
		if (this.sequence)
			throw new Error('I²C 控制器重复启动');
		const reg = this.io.reg;
		const clk = reg(0x54);
		const a = (clk >> 8) & 63;
		const div = (clk & 255) + 1 + (a ? ((clk >> 14) & 63) / a : 0);
		this.tick = this.classic ? this.mhz / 80 : this.mhz / (clk & (1 << 20) ? 17.5 : 40) * div;
		const h = reg(0x38);
		this.low = this.period(0);
		this.high = Math.max(2, Math.round(((h & 511) + ((h >> 9) & 127)) * this.tick));
		this.hold = Math.min(this.period(0x30), this.low - 1);
		this.sample = Math.min(this.period(0x34), this.high - 1);
		this.timeout = this.classic ? (reg(12) || Infinity) * this.tick : reg(12) & 32 ? Math.round(2 ** (reg(12) & 31) * this.tick) : Infinity;
		this.timedOut = false;
		this.lastFault = '';
		this.sequence = this.execute(clear);
	}

	private period(off: number) { return Math.max(2, Math.round(((this.io.reg(off) & 511) + 1) * this.tick)); }

	step(now: number) {
		const result = this.sequence!.next();
		if (!result.done) {
			this.next = now + result.value;
			return;
		}
		this.sequence = undefined;
		this.next = Infinity;
		const status = result.value;
		if (status !== END)
			this.sclLow = this.sdaLow = false;
		if (status === NACK || status === TIMEOUT)
			this.lastFault = status === NACK ? '主控未收到预期应答' : 'SCL 低电平超时';
		this.io.finish(status);
	}

	// On release SCL remains low until the network actually crosses VIH.
	private* rise(first: number) {
		this.sclLow = false;
		yield Math.min(first, this.timeout);
		if (!this.scl && this.timeout > first) {
			// Wake on actual threshold crossing, or on the MMIO timeout,
			// without polling every few clocks during clock stretching.
			this.waitScl = true;
			yield this.timeout - first;
			this.waitScl = false;
		}
		this.timedOut = !this.scl;
	}

	private* bit(low: boolean) {
		this.sclLow = true;
		yield this.hold;
		this.sdaLow = low;
		yield this.low - this.hold;
		yield* this.rise(this.sample);
		const value = this.sda;
		if (!this.timedOut)
			yield this.high - this.sample;
		this.sclLow = true;
		return value;
	}

	private* execute(clear: boolean): Generator<number, number> {
		const io = this.io;
		if (clear) {
			for (let n = (io.reg(0x80) >> 1) & 31; n > 0; n--) {
				yield* this.bit(false);
				if (this.timedOut)
					return TIMEOUT;
			}
			return 0;
		}
		for (let slot = 0; slot < (this.classic ? 16 : 8); slot++) {
			const cmd = io.reg(0x58 + 4 * slot);
			const op = (cmd >> 11) & 7;
			if (op === 6) {
				// START or repeated START. First release SDA while SCL is low.
				this.sdaLow = false;
				if (this.sclLow)
					yield this.low;
				yield* this.rise(this.period(0x44));
				if (this.timedOut)
					return TIMEOUT;
				this.sdaLow = true;
				yield this.period(0x40);
				this.sclLow = true;
			}
			else if (op === 1 || op === 3) {
				for (let n = cmd & 255; n > 0; n--) {
					const byte = op === 1 ? io.tx() : 255;
					if (byte < 0)
						throw new Error('I²C TX FIFO 缺少数据');
					let sampled = 0;
					for (let bit = 7; bit >= 0; bit--) {
						const level = yield* this.bit(!(byte & (1 << bit)));
						if (this.timedOut)
							return TIMEOUT;
						sampled = (sampled << 1) | Number(level);
					}
					// READ: the master drives ACK_VALUE, including the final NACK.
					const ackBit = yield* this.bit(op === 3 && !(cmd & 1024));
					if (this.timedOut)
						return TIMEOUT;
					if (op === 1 && (cmd & 256) && ackBit !== !!(cmd & 512)) {
						io.command_done(slot);
						return NACK;
					}
					if (op === 3 && !io.rx(sampled))
						throw new Error('I²C RX FIFO 溢出');
				}
			}
			else if (op === 2) {
				this.sclLow = true;
				yield this.hold;
				this.sdaLow = true;
				yield this.low - this.hold;
				yield* this.rise(this.period(0x4C));
				if (this.timedOut)
					return TIMEOUT;
				this.sdaLow = false;
				yield this.period(0x48);
				io.command_done(slot);
				return COMPLETE;
			}
			else if (op === 4) {
				io.command_done(slot);
				return END;
			}
			else {
				throw new Error(`未支持的 ESP I²C 指令 ${op}`);
			}
			io.command_done(slot);
		}
		throw new Error('I²C 缺少 STOP 或 END');
	}
}
