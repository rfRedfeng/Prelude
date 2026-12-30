import type { F429IO } from '../io.ts';
import { only, TICKS, unknown } from './common.ts';

const CEN = 1, UDIS = 2, URS = 4, ARPE = 128;
const IRQ = 29;

// TIM3 upcounter. Phase is measured in 1/TICKS of an input clock period,
// retaining prescaler progress across CPU yields and APB clock changes.
export class Timer3 {
	private io: F429IO;
	private now: number;
	private phase = 0;
	private cr = 0;
	private dier = 0;
	private sr = 0;
	private mode = 0;
	private enable = 0;
	private cnt = 0;
	private psc = 0;
	private arr = 0xffff;
	private compare = [0, 0];
	private divider = 1;
	private limit = 0xffff;
	private active = [0, 0];
	private updates = 0;

	constructor(io: F429IO, now: number) {
		this.io = io;
		this.now = now;
	}

	private get enabled() { return !!(this.io.clocks.apb1 & 2); }
	private get running() { return this.enabled && (this.cr & CEN) && this.limit > 0; }
	private get wrap() { return (this.cnt <= this.limit ? this.limit : 0xffff) + 1 - this.cnt; }

	irq() {
		if (this.enabled && (this.dier & this.sr & 1)) this.io.pend(IRQ);
	}

	output(i: number) {
		const flags = this.enable >>> (8 + 4 * i);
		if (!this.enabled || !(flags & 1)) return undefined;
		const type = (this.mode >>> (4 + 8 * i)) & 7;
		if (type !== 6 && type !== 7) throw Error('TIM3 通道仅支持 PWM1 和 PWM2');
		const high = type === 6 ? this.cnt < this.active[i] : this.cnt >= this.active[i];
		return flags & 2 ? !high : high;
	}

	private load(software: boolean) {
		this.cnt = 0;
		if (this.cr & UDIS) return;
		this.divider = this.psc + 1;
		this.limit = this.arr;
		this.active[0] = this.compare[0];
		this.active[1] = this.compare[1];
		if (!software) this.updates++;
		if (!software || !(this.cr & URS)) {
			this.sr |= 1;
			this.irq();
		}
	}

	get next() {
		if (!this.running) return Infinity;
		let distance = this.wrap;
		for (let i = 0; i < 2; i++) {
			if ((this.enable & (1 << (8 + 4 * i))) && this.active[i] > this.cnt)
				distance = Math.min(distance, this.active[i] - this.cnt);
		}
		const ticks = (distance * this.divider * TICKS - this.phase) / this.io.clocks.tim3;
		return this.now + Math.max(1, Math.ceil(ticks));
	}

	advance(now: number) {
		const dt = now - this.now;
		this.now = now;
		if (!this.running || !dt) return false;
		const before3 = this.output(0), before4 = this.output(1);
		this.phase += dt * this.io.clocks.tim3;
		while (this.running) {
			const period = TICKS * this.divider;
			const wrap = this.wrap;
			const steps = Math.min(wrap, Math.floor(this.phase / period));
			if (steps === 0) break;
			this.phase -= steps * period;
			for (let i = 0; i < 2; i++) {
				const cmp = this.active[i];
				if ((cmp > this.cnt && cmp < this.cnt + wrap && cmp <= this.cnt + steps)
					|| (steps === wrap && (!cmp || cmp > this.limit))) this.sr |= 8 << i;
			}
			if (steps === wrap) this.load(false);
			else this.cnt += steps;
		}
		return before3 !== this.output(0) || before4 !== this.output(1);
	}

	read(offset: number) {
		if (!this.enabled) return 0;
		switch (offset) {
			case 0: return this.cr;
			case 4: case 8: case 0x14: case 0x18: return 0;
			case 0xc: return this.dier;
			case 0x10: return this.sr;
			case 0x1c: return this.mode;
			case 0x20: return this.enable;
			case 0x24: return this.cnt;
			case 0x28: return this.psc;
			case 0x2c: return this.arr;
			case 0x3c: return this.compare[0];
			case 0x40: return this.compare[1];
			default: return unknown('TIM3', offset);
		}
	}

	write(offset: number, value: number) {
		if (!this.enabled) return;
		const low = value & 0xffff;
		switch (offset) {
			case 0:
				only('TIM3.CR1', value, CEN | UDIS | URS | ARPE);
				this.cr = value;
				if (!(value & ARPE)) this.limit = this.arr;
				return;
			case 4: case 8: case 0x18: only('TIM3 仅支持内部时钟、CH3/CH4', value, 0); return;
			case 0xc:
				only('TIM3.DIER', value, 1);
				this.dier = value;
				this.irq();
				return;
			case 0x10: this.sr &= low; return;
			case 0x14:
				only('TIM3.EGR', value, 1);
				if (value & 1) {
					this.phase = 0;
					this.load(true);
				}
				return;
			case 0x1c:
				only('TIM3.CCMR2', value, 0x7878);
				this.mode = value;
				for (let i = 0; i < 2; i++)
					if (!(value & (8 << (8 * i)))) this.active[i] = this.compare[i];
				return;
			case 0x20:
				only('TIM3.CCER', value, 0x3300);
				this.enable = value;
				return;
			case 0x24: this.cnt = low; return;
			case 0x28: this.psc = low; return;
			case 0x2c:
				this.arr = low;
				if (!(this.cr & ARPE)) this.limit = low;
				return;
			case 0x3c: case 0x40: {
				const i = offset === 0x3c ? 0 : 1;
				this.compare[i] = low;
				if (!(this.mode & (8 << (8 * i)))) this.active[i] = low;
				return;
			}
			default: unknown('TIM3', offset);
		}
	}

	snapshot() {
		return { 'TIM3.CR1': this.cr, 'TIM3.DIER': this.dier, 'TIM3.SR': this.sr, 'TIM3.CNT': this.cnt,
			'TIM3.PSC': this.psc, 'TIM3.ARR': this.arr, 'TIM3.CCMR2': this.mode, 'TIM3.CCER': this.enable,
			'TIM3.CCR3': this.compare[0], 'TIM3.CCR4': this.compare[1], 'TIM3.updates': this.updates };
	}
}
