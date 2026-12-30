// Cortex-M4 PM0214, NVIC and SysTick. Four implemented priority bits on F429.
import { ticksPerUs } from '../clocks.ts';

const ISER = 0xe000e100, ICER = 0xe000e180, ISPR = 0xe000e200, ICPR = 0xe000e280, IABR = 0xe000e300;
const IPR = 0xe000e400, SHPR = 0xe000ed18, AIRCR = 0xe000ed0c, ICSR = 0xe000ed04;
const COUNT = 91;
const bit = (irq: number) => 1 << (irq & 31);

export class Interrupts {
	private enabled = new Uint32Array(3);
	private pending = new Uint32Array(3);
	private stack: number[] = [];
	private priority = new Uint8Array(92);
	private system = new Uint8Array(12);
	private group = 0;
	private tick = false;

	pend(irq: number) {
		if (irq === -1) this.tick = true;
		else if (irq >= 0 && irq < COUNT && Number.isInteger(irq)) this.pending[irq >>> 5] |= bit(irq);
		else throw Error('F429 IRQ 编号超出范围 ' + irq);
	}

	private rank(irq: number) { return irq < 0 ? this.system[11] : this.priority[irq]; }

	private candidate() {
		let best = this.tick ? -1 : undefined;
		for (let bank = 0; bank < 3; bank++) {
			let ready = this.pending[bank] & this.enabled[bank];
			while (ready) {
				const irq = 32 * bank + 31 - Math.clz32(ready & -ready);
				// For identical priorities the lower exception number wins.
				if (best === undefined || this.rank(irq) < this.rank(best)) best = irq;
				ready &= ready - 1;
			}
		}
		return best;
	}

	take() {
		const best = this.candidate();
		if (best === undefined) return;
		const active = this.stack.at(-1);
		// Bits below the binary point order pending requests but cannot preempt.
		const shift = Math.max(4, this.group + 1);
		if (active !== undefined && (this.rank(best) >>> shift) >= (this.rank(active) >>> shift)) return;
		if (best === -1) this.tick = false;
		else this.pending[best >>> 5] &= ~bit(best);
		this.stack.push(best);
		return best;
	}

	complete(irq: number) {
		if (irq !== this.stack.at(-1)) throw Error('异常返回顺序与活动中断不一致');
		this.stack.pop();
	}

	private active(bank: number) {
		let word = 0;
		for (const irq of this.stack) if (irq >>> 5 === bank) word |= bit(irq);
		return word >>> 0;
	}

	read(a: number) {
		const bank = (a >>> 2) & 31;
		if (bank < 3 && (a >= ISER && a < ISER + 12 || a >= ICER && a < ICER + 12)) return this.enabled[bank];
		if (bank < 3 && (a >= ISPR && a < ISPR + 12 || a >= ICPR && a < ICPR + 12)) return this.pending[bank];
		if (a >= IABR && a < IABR + 12) return this.active(bank);
		if (a >= IPR && a < IPR + 92) return new DataView(this.priority.buffer).getUint32(a - IPR, true);
		if (a >= SHPR && a < SHPR + 12) return new DataView(this.system.buffer).getUint32(a - SHPR, true);
		if (a === AIRCR) return (0xfa050000 | this.group << 8) >>> 0;
		if (a === ICSR) {
			const current = this.stack.at(-1), pending = this.candidate();
			return (current === undefined ? 0 : current + 16) | (this.stack.length < 2 ? 1 << 11 : 0)
				| (pending === undefined ? 0 : (pending + 16) << 12) | (this.tick ? 1 << 26 : 0)
				| (this.pending.some(word => word) ? 1 << 22 : 0);
		}
		throw Error('未建模中断寄存器 0x' + a.toString(16));
	}

	write(a: number, word: number, mask: number) {
		const bank = (a >>> 2) & 31;
		const bits = word & (bank === 2 ? 0x07ffffff : -1);
		if (a >= ISER && a < ISER + 12) this.enabled[bank] |= bits;
		else if (a >= ICER && a < ICER + 12) this.enabled[bank] &= ~bits;
		else if (a >= ISPR && a < ISPR + 12) this.pending[bank] |= bits;
		else if (a >= ICPR && a < ICPR + 12) this.pending[bank] &= ~bits;
		else if (a >= IPR && a < IPR + 92 || a >= SHPR && a < SHPR + 12) {
			const arr = a >= SHPR ? this.system : this.priority;
			const offset = a - (a >= SHPR ? SHPR : IPR);
			for (let i = 0; i < 4; i++) if (mask & (255 << (8 * i))) arr[offset + i] = (word >>> (8 * i)) & 0xf0;
		}
		else if (a === AIRCR) {
			if (word >>> 16 !== 0x5fa) return;
			if (word & 7) throw Error('未建模 AIRCR 系统复位');
			this.group = (word >>> 8) & 7;
		}
		else if (a === ICSR) {
			if (word & ((1 << 31) | (3 << 27))) throw Error('未建模 NMI 或 PendSV');
			if (word & (1 << 25)) this.tick = false;
			if (word & (1 << 26)) this.tick = true;
		}
		else throw Error('中断寄存器不可写 0x' + a.toString(16));
	}

	snapshot(): Record<string, number> {
		const data: Record<string, number> = { 'SCB.ICSR': this.read(ICSR), 'SCB.AIRCR': this.read(AIRCR) };
		for (let i = 0; i < 3; i++) {
			data['NVIC.ISER' + i] = this.enabled[i];
			data['NVIC.ISPR' + i] = this.pending[i];
			data['NVIC.IABR' + i] = this.active(i);
		}
		return data;
	}
}

export class SysTick {
	private control = 0;
	private load = 0;
	private current = 0;
	private flag = false;
	private phase = 0;

	private get remaining() { return this.current || this.load + 1; }
	private get divider() { return this.control & 4 ? 1 : 8; }
	private get running() { return (this.control & 1) && (this.current || this.load); }
	private get csr() { return this.control | (this.flag ? 1 << 16 : 0); }

	next(now: number, mhz: number) {
		if (!this.running) return Infinity;
		return now + Math.max(1, Math.ceil((this.remaining - this.phase) * ticksPerUs * this.divider / mhz - 1e-9));
	}

	// Current counts to zero using the OLD frequency up to each committed
	// switch. LOAD is sampled only at the next reload, not when written.
	elapse(ticks: number, mhz: number, irq: Interrupts) {
		if (!this.running || !ticks) return;
		const cycles = this.phase + ticks * mhz / (ticksPerUs * this.divider);
		const whole = Math.floor(cycles + 1e-10);
		this.phase = Math.max(0, cycles - whole);
		if (!whole) return;
		if (whole < this.remaining) {
			this.current = this.remaining - whole;
			return;
		}
		const after = (whole - this.remaining) % (this.load + 1);
		this.current = after ? this.load + 1 - after : 0;
		this.flag = true;
		if (this.control & 2) irq.pend(-1);
	}

	read(offset: number) {
		if (offset === 0) {
			const value = this.csr;
			this.flag = false;
			return value;
		}
		if (offset === 4) return this.load;
		if (offset === 8) return this.current;
		throw Error('未建模 SysTick 校准值');
	}

	write(offset: number, word: number) {
		if (offset === 0) this.control = word & 7;
		else if (offset === 4) this.load = word & 0xffffff;
		else if (offset === 8) {
			this.flag = false;
			this.current = this.phase = 0;
		}
		else throw Error('SysTick 寄存器不可写');
	}

	snapshot() { return { 'SysTick.CTRL': this.csr, 'SysTick.LOAD': this.load, 'SysTick.VAL': this.current }; }
}
