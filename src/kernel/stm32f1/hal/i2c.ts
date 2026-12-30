// RM0008 I2C v1, master, 7-bit addressing, standard mode. Open drain only.
// An address is shifted like any byte. ACK and received bits come only from IDR.
const SB = 1, ADDR = 2, BTF = 4, RXNE = 64, TXE = 128, AF = 1024;
const START = 256, STOP = 512, ACK = 1024;
type Line = 'scl' | 'sda';

export class I2cMaster {
	cr1 = 0;
	cr2 = 0;
	sr1 = 0;
	sr2 = 0;
	ccr = 0;
	rise = 0;
	oar = 0;
	oar2 = 0;
	sdaLow = false;
	sclLow = false;
	next = Infinity;
	private addrRead = false;
	private receiving = false;
	private rx: number[] = [];
	private transfer?: Generator<number, void>;
	private sample: (line: Line) => boolean;
	private now = 0;

	constructor(sample: (line: Line) => boolean) {
		this.sample = sample;
	}

	get errorIrq() { return !!((this.cr2 & 256) && (this.sr1 & 0xf00)); }
	get eventIrq() {
		return !!((this.cr2 & 512) && (this.sr1 & (SB | ADDR | BTF | (this.cr2 & 1024 ? RXNE | TXE : 0))));
	}
	private get half() { return Math.max(4, this.ccr & 4095); }

	private *raise() {
		this.sclLow = false;
		// Allow a released line to settle, including RC rise and slave clock stretching.
		do { yield 1; } while (!this.sample('scl'));
		yield this.half - 1;
	}

	private *start() {
		this.sdaLow = false;
		yield this.half;
		yield* this.raise();
		while (!this.sample('sda')) yield this.half;
		this.sdaLow = true;
		yield this.half;
		this.sclLow = true;
		this.cr1 &= ~START;
		this.sr2 = 3; // MSL + BUSY
		this.sr1 |= SB;
	}

	private *stop() {
		this.sclLow = true;
		this.sdaLow = true;
		yield this.half;
		yield* this.raise();
		this.sdaLow = false;
		yield this.half;
		this.sr2 = 0;
		this.sr1 &= ~(SB | ADDR | BTF | TXE);
		this.cr1 &= ~STOP;
	}

	private *bit(low: boolean) {
		this.sdaLow = low;
		yield this.half;
		yield* this.raise();
		const high = this.sample('sda');
		this.sclLow = true;
		return Number(high);
	}

	private *send(byte: number, address: boolean) {
		for (let mask = 128; mask; mask >>= 1)
			yield* this.bit(!(byte & mask));
		if (yield* this.bit(false)) {
			this.sr1 |= AF;
			return;
		}
		if (address) {
			this.sr2 = 3 | (byte & 1 ? 0 : 4);
			this.sr1 |= ADDR;
			this.addrRead = false;
		}
		else this.sr1 |= TXE | BTF;
	}

	private *receive() {
		let byte = 0;
		for (let i = 0; i < 8; i++)
			byte = byte * 2 + (yield* this.bit(false));
		const ack = !!(this.cr1 & ACK);
		yield* this.bit(ack);
		this.sdaLow = false;
		this.rx.push(byte);
		this.sr1 |= RXNE;
		if (this.rx.length === 2) this.sr1 |= BTF;
		if (!ack) this.receiving = false;
	}

	// Called by the chip only after the current instruction or a line deadline.
	advance(now: number) {
		this.now = now;
		if (this.transfer && now < this.next) return false;
		const old = [this.sdaLow, this.sclLow];
		for (;;) {
			if (!this.transfer) {
				if (this.cr1 & STOP) this.transfer = this.stop();
				else if (this.cr1 & START) this.transfer = this.start();
				else if (this.receiving && this.rx.length < 2) this.transfer = this.receive();
				else break;
			}
			const step = this.transfer.next();
			if (!step.done) {
				this.next = this.now + step.value;
				return old[0] !== this.sdaLow || old[1] !== this.sclLow;
			}
			this.transfer = undefined;
		}
		this.next = Infinity;
		return old[0] !== this.sdaLow || old[1] !== this.sclLow;
	}

	read(offset: number) {
		switch (offset) {
			case 0: return this.cr1;
			case 4: return this.cr2;
			case 8: return this.oar;
			case 12: return this.oar2;
			case 16: {
				const byte = this.rx.shift() ?? 0;
				this.sr1 &= ~BTF;
				if (!this.rx.length) this.sr1 &= ~RXNE;
				return byte;
			}
			case 20:
				this.addrRead = !!(this.sr1 & ADDR);
				return this.sr1;
			case 24:
				if (this.addrRead) {
					this.addrRead = false;
					this.sr1 &= ~ADDR;
					if (this.sr2 & 4) this.sr1 |= TXE;
					else this.receiving = true;
				}
				return this.sr2;
			case 28: return this.ccr;
			case 32: return this.rise;
			default: throw Error('未支持的 I²C 寄存器');
		}
	}

	write(offset: number, value: number) {
		value &= 65535;
		switch (offset) {
			case 0:
				if (value & 0x8000 || !(value & 1)) {
					this.transfer = undefined;
					this.next = Infinity;
					this.rx.length = 0;
					this.sdaLow = this.sclLow = this.addrRead = this.receiving = false;
					this.sr1 = this.sr2 = 0;
				}
				if (value & STOP) this.receiving = false;
				this.cr1 = value;
				break;
			case 4:
				if (value & 0x800) throw Error('I²C DMA 尚未支持');
				this.cr2 = value;
				break;
			case 8: this.oar = value; break;
			case 12: this.oar2 = value; break;
			case 16: {
				const address = !!(this.sr1 & SB);
				if (this.transfer || (!address && !(this.sr1 & TXE))) throw Error('I²C 写入时序未支持');
				this.sr1 &= ~(SB | TXE | BTF);
				this.transfer = this.send(value, address);
				this.next = 0;
				break;
			}
			case 20: this.sr1 &= value | ~0xf00; break;
			case 28:
				if (value & 0x8000) throw Error('当前 I²C1 只支持标准模式');
				this.ccr = value;
				break;
			case 32: this.rise = value; break;
			default: throw Error('未支持的 I²C 寄存器写入');
		}
	}
}
