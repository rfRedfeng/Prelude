// RM0090 §7.3, RCC for STM32F42xxx/43xxx. Rates are MHz. The public clock
// never changes units. Oscillator delays below are synthetic lab stimuli.
export const ticksPerUs = 720;
export const RCC = 0x40023800;
export const PWR = 0x40007000;
const HSI = 1, HSE = 1 << 16, PLL = 1 << 24;
const sources = [HSI, HSE, PLL];
const hpre = [1, 1, 1, 1, 1, 1, 1, 1, 2, 4, 8, 16, 64, 128, 256, 512];
const ppre = [1, 1, 1, 1, 2, 4, 8, 16];

export class Clocks {
	private now = 0;
	private readonly hse: number;
	private readonly maxMHz: number;
	private cr = 0x83;
	private pll = 0x24003010;
	private cfgr = 0;
	private dckcfgr = 0;
	private backup = 0;
	private reset = 0x0e000000;
	private watchdog = false;
	private power = 0xc000;
	private readonly ready = new Map<number, number>();
	private lowReady = Infinity;
	private backupReady = Infinity;
	ahb1 = 1 << 20;
	apb1 = 0;
	apb2 = 0;
	ahb1Reset = 0;

	constructor(hseMHz = 25, maxMHz = 180) {
		// Zero lets a test remove the external clock without faking HSERDY.
		if (!Number.isFinite(hseMHz) || hseMHz < 0 || hseMHz > 26)
			throw Error('F429 外部时钟须为 0（缺失）或 0 到 26 MHz');
		this.hse = hseMHz;
		this.maxMHz = maxMHz;
	}

	get bdcr() { return this.backup; }
	get csr() { return this.reset; }
	get lsiReady() { return !!(this.reset & 2); }
	get lseReady() { return !!(this.backup & 2); }
	get next() {
		let t = Math.min(this.lowReady, this.backupReady);
		for (const ready of this.ready.values()) t = Math.min(t, ready);
		return t;
	}

	private get pllSource() { return this.pll & (1 << 22) ? HSE : HSI; }
	private get pllMHz() {
		const m = this.pll & 63, n = (this.pll >>> 6) & 511, p = 2 + 2 * ((this.pll >>> 16) & 3);
		const src = this.pllSource === HSE ? this.hse : 16;
		const vco = src * n / m;
		if (m < 2 || n < 50 || n > 432 || src / m < 1 || src / m > 2 || vco < 100 || vco > 432 || vco / p > this.maxMHz)
			throw Error('F4 PLL 参数超出课程模型范围 · ' + this.maxMHz + ' MHz');
		return vco / p;
	}

	private get actual() { return sources[(this.cfgr >>> 2) & 3]; }
	get sysclk() { return this.actual === HSI ? 16 : this.actual === HSE ? this.hse : this.pllMHz; }
	get hclk() { return this.sysclk / hpre[(this.cfgr >>> 4) & 15]; }
	get pclk1() { return this.hclk / ppre[(this.cfgr >>> 10) & 7]; }
	get pclk2() { return this.hclk / ppre[(this.cfgr >>> 13) & 7]; }
	get tim3() {
		const multiple = this.dckcfgr & (1 << 24) ? 4 : 2;
		return Math.min(this.hclk, this.pclk1 * multiple);
	}

	// An enabled PLL waits for its own source. SW is a request and SWS is
	// the clock actually supplying the core, including during failed startup.
	private schedule() {
		for (const source of sources) {
			const available = source === PLL ? this.cr & (this.pllSource << 1) : source === HSI || this.hse;
			if (!(this.cr & source) || !available) {
				this.ready.delete(source);
				this.cr &= ~(source << 1);
			}
			else if (!(this.cr & (source << 1)) && !this.ready.has(source)) {
				const delay = source === HSI ? 1 : source === HSE ? 8 : 5;
				this.ready.set(source, this.now + delay * ticksPerUs);
			}
		}
		const sw = this.cfgr & 3;
		if (this.cr & (sources[sw] << 1))
			this.cfgr = (this.cfgr & ~12) | (sw << 2);
	}

	advance(now: number) {
		if (!Number.isSafeInteger(now) || now < this.now) throw Error('F429 时钟目标时刻无效');
		while (this.next <= now) {
			this.now = this.next;
			for (const [source, until] of this.ready) {
				if (until > this.now) continue;
				if (source === PLL) void this.pllMHz;
				this.cr |= source << 1;
				this.ready.delete(source);
			}
			if (this.lowReady <= this.now) {
				this.reset |= 2;
				this.lowReady = Infinity;
			}
			if (this.backupReady <= this.now) {
				this.backup |= 2;
				this.backupReady = Infinity;
			}
			this.schedule();
		}
		this.now = now;
	}

	startWatchdog() {
		this.watchdog = true;
		this.setLSI(true);
	}

	// The backup oscillator and RTC domain survive a system reset.
	watchdogReset(previous: Clocks) {
		this.backup = previous.backup;
		this.backupReady = previous.backupReady;
		this.reset = (previous.csr & 0xfe000000) | (1 << 29) | (1 << 26);
	}

	private setLSI(on: boolean) {
		if (on && !(this.reset & 1)) {
			this.reset |= 1;
			this.lowReady = this.now + 3 * ticksPerUs;
		}
		else if (!on) {
			this.reset &= ~3;
			this.lowReady = Infinity;
		}
	}

	private setBackup(value: number) {
		if (!(this.power & (1 << 8))) return; // PWR_CR.DBP
		if (value & (1 << 16)) {
			this.backup = 1 << 16;
			this.backupReady = Infinity;
			return;
		}
		const source = this.backup & 0x300;
		if (source && source !== (value & 0x300))
			throw Error('切换 RTC 时钟源前须先复位备份域');
		if (value & 1) {
			if (!(this.backup & 1)) this.backupReady = this.now + 16 * ticksPerUs;
		}
		else this.backupReady = Infinity;
		this.backup = (value & 0x8305) | (value & 1 ? this.backup & 2 : 0);
	}

	read(address: number) {
		switch (address) {
			case RCC: return this.cr;
			case RCC + 4: return this.pll;
			case RCC + 8: return this.cfgr;
			case RCC + 12: return 0;
			case RCC + 0x10: return this.ahb1Reset;
			case RCC + 0x30: return this.ahb1;
			case RCC + 0x40: return this.apb1;
			case RCC + 0x44: return this.apb2;
			case RCC + 0x70: return this.backup;
			case RCC + 0x74: return this.reset >>> 0;
			case RCC + 0x8c: return this.dckcfgr;
			case PWR: return this.apb1 & (1 << 28) ? this.power : 0;
			case PWR + 4: return this.apb1 & (1 << 28) ? (1 << 14) | (this.power & (3 << 16)) : 0;
			default: throw Error('F429 时钟或电源寄存器未建模 0x' + address.toString(16));
		}
	}

	write(address: number, value: number) {
		switch (address) {
			case RCC: {
				if (value & ((1 << 28) | (1 << 26) | (1 << 19))) throw Error('未建模 PLLSAI、PLLI2S 或 CSS');
				const keep = this.actual | (this.actual === PLL ? this.pllSource : 0);
				this.cr = (this.cr & ~0x010500f9) | (value & 0x010500f9) | keep;
				this.schedule();
				break;
			}
			case RCC + 4:
				if ((this.cr & PLL) && this.pll !== value) throw Error('PLL 运行中不能改写 PLLCFGR');
				this.pll = value;
				break;
			case RCC + 8:
				if ((value & 3) === 3) throw Error('F429 系统时钟源选择无效');
				this.cfgr = (this.cfgr & 12) | (value & 0x0000fcf3);
				this.schedule();
				break;
			case RCC + 12:
				if (value & 0x7f00) throw Error('未建模 RCC 就绪中断');
				break;
			case RCC + 0x10:
				if (value & ~0x7ff) throw Error('仅支持 GPIO 端口复位');
				this.ahb1Reset = value;
				break;
			case RCC + 0x30: this.ahb1 = value; break;
			case RCC + 0x40: this.apb1 = value; break;
			case RCC + 0x44: this.apb2 = value; break;
			case RCC + 0x70: this.setBackup(value); break;
			case RCC + 0x74:
				if (value & (1 << 24)) this.reset &= 3;
				this.setLSI(!!(value & 1) || this.watchdog);
				break;
			case RCC + 0x8c: this.dckcfgr = value & (1 << 24); break;
			case PWR:
				if (this.apb1 & (1 << 28)) this.power = value & 0x3c100;
				break;
			default: throw Error('F429 时钟或电源寄存器不可写 0x' + address.toString(16));
		}
	}

	snapshot() {
		return {
			'RCC.CR': this.cr, 'RCC.PLLCFGR': this.pll, 'RCC.CFGR': this.cfgr,
			'RCC.AHB1ENR': this.ahb1, 'RCC.APB1ENR': this.apb1, 'RCC.APB2ENR': this.apb2,
			'RCC.BDCR': this.bdcr, 'RCC.CSR': this.csr >>> 0, 'RCC.DCKCFGR': this.dckcfgr,
			'RCC.SYSCLK': this.sysclk, 'RCC.HCLK': this.hclk, 'RCC.PCLK1': this.pclk1,
			'RCC.PCLK2': this.pclk2, 'RCC.TIM3': this.tim3,
		};
	}
}
