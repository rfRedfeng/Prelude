import type { F429IO } from '../io.ts';
import { only, TICKS, unknown } from './common.ts';

const TXE = 128, TC = 64, RXNE = 32, ORE = 8, FE = 2;
const UE = 1 << 13, TE = 8, RE = 4;
const IRQ = 37;

interface Frame {
	start: number;
	period: number;
	data: number;
	bit: number;
}

// Asynchronous 8N1 with 16x oversampling. Sample PA10 at bit centres. PA9 is
// stamped onto a real circuit by PinChannel; writing DR never writes the receiver.
export class Usart1 {
	private io: F429IO;
	private sr = TXE | TC;
	private cr = 0;
	private brr = 0;
	private data = 0;
	private tx?: Frame;
	private holding?: number;
	private rx?: Frame;
	private lastRx = false;
	private readStatus = false;
	private now = 0;
	private outputBuffer = '';
	private sent = 0;
	private received = 0;

	constructor(io: F429IO) { this.io = io; }

	private get enabled() { return !!(this.io.clocks.apb2 & (1 << 4)); }
	private get period() {
		if (this.brr < 16) throw Error('USART1 需配置有效的 16 倍采样 BRR');
		return TICKS * this.brr / this.io.clocks.pclk2;
	}

	get output() {
		if (!this.enabled || (this.cr & (UE | TE)) !== (UE | TE)) return undefined;
		if (!this.tx || this.tx.bit === 9) return true;
		return this.tx.bit !== 0 && !!(this.tx.data & (1 << (this.tx.bit - 1)));
	}

	irq() {
		if (this.enabled && (this.cr & UE) && ((this.sr & this.cr & (TXE | TC | RXNE)) || ((this.sr & ORE) && (this.cr & RXNE))))
			this.io.pend(IRQ);
	}

	private startTx(start: number, data: number) {
		this.tx = { start, period: this.period, data, bit: 0 };
		this.sr = (this.sr | TXE) & ~TC;
		this.irq();
	}

	get next() {
		return Math.min(
			this.tx ? Math.ceil(this.tx.start + this.tx.period * (this.tx.bit + 1)) : Infinity,
			this.rx ? Math.ceil(this.rx.start + this.rx.period * (this.rx.bit + 0.5)) : Infinity,
		);
	}

	sample(now: number) {
		if ((this.tx || this.rx) && (!this.enabled || (this.tx ?? this.rx)!.period !== this.period))
			throw Error('USART1 暂不支持传输中停钟或变频');
		const active = this.enabled && (this.cr & (UE | RE)) === (UE | RE) && this.io.af(10, 7);
		const level = active && this.io.level(10);
		if (!active) this.rx = undefined;
		else if (!this.rx && this.lastRx && !level)
			this.rx = { start: now, period: this.period, data: 0, bit: 0 };
		this.lastRx = level;
	}

	private receiveBit(frame: Frame) {
		const high = this.io.level(10);
		if (frame.bit === 0 && high) this.rx = undefined;
		else if (frame.bit === 9) {
			if (!high) this.sr |= FE;
			if (this.sr & RXNE) this.sr |= ORE;
			else {
				this.data = frame.data;
				this.sr |= RXNE;
				this.received++;
			}
			this.rx = undefined;
			this.irq();
		}
		else {
			if (high) frame.data |= 1 << (frame.bit - 1);
			frame.bit++;
		}
	}

	advance(now: number) {
		this.now = now;
		const prev = this.output;
		while (this.next <= now) {
			const t = this.next;
			const { tx, rx } = this;
			if (tx && Math.ceil(tx.start + tx.period * (tx.bit + 1)) === t && ++tx.bit === 10) {
				this.sent++;
				this.outputBuffer += String.fromCharCode(tx.data);
				if (this.outputBuffer.length > 65536) throw Error('USART1 待读取字节过多');
				if (this.holding === undefined) {
					this.tx = undefined;
					this.sr |= TC;
					this.irq();
				}
				else {
					this.startTx(tx.start + tx.period * 10, this.holding);
					this.holding = undefined;
				}
			}
			if (rx && Math.ceil(rx.start + rx.period * (rx.bit + 0.5)) === t)
				this.receiveBit(rx);
		}
		return prev !== this.output;
	}

	read(offset: number, effects: boolean) {
		if (!this.enabled) return 0;
		switch (offset) {
			case 0:
				if (effects) this.readStatus = true;
				return this.sr;
			case 4:
				if (effects) {
					this.sr &= ~(RXNE | (this.readStatus ? ORE | FE : 0));
					this.readStatus = false;
				}
				return this.data;
			case 8: return this.brr;
			case 12: return this.cr;
			case 16: case 20: case 24: return 0;
			default: return unknown('USART1', offset);
		}
	}

	write(offset: number, value: number) {
		if (!this.enabled) return;
		switch (offset) {
			case 0: this.sr &= value | ~(RXNE | TC); return;
			case 4:
				if ((this.cr & (UE | TE)) !== (UE | TE)) throw Error('USART1 发送未使能');
				if (!(this.sr & TXE)) throw Error('USART1 写 DR 时 TXE 未就绪');
				if (!this.tx) this.startTx(this.now, value & 255);
				else {
					this.holding = value & 255;
					this.sr &= ~TXE;
				}
				return;
			case 8:
				if (this.tx || this.rx) throw Error('USART1 传输中不支持修改波特率');
				this.brr = value & 0xffff;
				return;
			case 12:
				only('USART1.CR1', value, UE | TE | RE | RXNE | TC | TXE);
				if (this.tx && (value & (UE | TE)) !== (UE | TE)) throw Error('USART1 传输中不支持关闭发送');
				this.cr = value;
				this.irq();
				return;
			case 16: case 20: case 24: only('USART1 仅支持 8N1 查询或中断', value, 0); return;
			default: unknown('USART1', offset);
		}
	}

	drain() {
		const chunk = this.outputBuffer;
		this.outputBuffer = '';
		return chunk;
	}

	snapshot() {
		return { 'USART1.SR': this.sr, 'USART1.DR': this.data, 'USART1.BRR': this.brr, 'USART1.CR1': this.cr,
			'USART1.txBytes': this.sent, 'USART1.rxBytes': this.received };
	}
}
