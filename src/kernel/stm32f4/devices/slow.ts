import type { F429IO } from '../io.ts';
import { PWR } from '../clocks.ts';
import { only, SECOND, unknown } from './common.ts';

// The watchdog always counts nominal 32 kHz LSI pulses, not HCLK cycles.
export class Watchdog {
	private readonly io: F429IO;
	private now = 0;
	private unlocked = false;
	private started = false;
	private reload = 4095;
	private pr = 0;
	private feeds = 0;
	expired = false;
	next = Infinity;

	constructor(io: F429IO) { this.io = io; }

	private arm() {
		if (!this.io.clocks.lsiReady) return;
		const divider = 4 << Math.min(this.pr, 6);
		this.next = this.now + (this.reload + 1) * divider * (SECOND / 32_000);
	}

	sample(now: number) {
		this.now = now;
		if (this.started && this.next === Infinity && !this.expired) this.arm();
	}

	advance(now: number) {
		this.now = now;
		if (now >= this.next) {
			this.expired = true;
			this.next = Infinity;
		}
	}

	read(offset: number) {
		switch (offset) {
			case 0: case 12: return 0;
			case 4: return this.pr;
			case 8: return this.reload;
			default: return unknown('IWDG', offset);
		}
	}

	write(offset: number, value: number) {
		switch (offset) {
			case 0:
				this.unlocked = (value & 0xffff) === 0x5555;
				if ((value & 0xffff) === 0xcccc && !this.started) {
					this.io.clocks.startWatchdog();
					this.started = true;
					this.arm();
				}
				if ((value & 0xffff) === 0xaaaa && this.started) {
					this.feeds++;
					this.arm();
				}
				return;
			case 4:
				if (this.unlocked) this.pr = value & 7;
				return;
			case 8:
				if (this.unlocked) this.reload = value & 4095;
				return;
			default: unknown('IWDG', offset);
		}
	}

	snapshot() {
		return { 'IWDG.PR': this.pr, 'IWDG.RLR': this.reload, 'IWDG.started': Number(this.started),
			'IWDG.feeds': this.feeds, 'IWDG.expired': Number(this.expired) };
	}
}

const bcd = (n: number) => ((Math.floor(n / 10) << 4) | (n % 10));
function decode(n: number, max: number, min = 0) {
	const lo = n & 15, hi = n >>> 4, v = hi * 10 + lo;
	if (lo > 9 || hi > 9 || v < min || v > max) throw Error('RTC 无效的 BCD 时间或日期');
	return v;
}

const RTCEN = 1 << 15, BDRST = 1 << 16;
const INIT = 128, INITF = 64, RSF = 32;

// The Date object below only converts an explicit UTC timestamp to Gregorian
// fields. No host clock, timezone, storage or other simulation is observed.
export class Calendar {
	private readonly io: F429IO;
	private now: number;
	private pr = 0x7f00ff;
	private tr = 0;
	private dr = 0x2101;
	private cr = 0;
	private init = false;
	private key = 0;
	private frac = 0;
	private latched?: number;
	private synced = true;
	private bkp = new Uint32Array(20);

	constructor(io: F429IO, now: number, previous?: Calendar) {
		this.io = io;
		this.now = now;
		if (previous) {
			this.pr = previous.pr;
			this.tr = previous.tr;
			this.dr = previous.dr;
			this.cr = previous.cr;
			this.frac = previous.frac;
			this.bkp.set(previous.bkp);
		}
	}

	private get enabled() {
		const { bdcr, lseReady } = this.io.clocks;
		if (!(bdcr & RTCEN)) return false;
		if ((bdcr & 0x300) !== 0x100) throw Error('RTC 仅支持 LSE 32768 Hz');
		return lseReady;
	}

	private get interval() {
		return ((this.pr >>> 16) + 1) * ((this.pr & 0x7fff) + 1) * (SECOND / 32768);
	}

	sample() {
		if (this.io.clocks.bdcr & BDRST) {
			this.bkp.fill(0);
			this.key = this.frac = this.tr = this.cr = 0;
			this.dr = 0x2101;
			this.pr = 0x7f00ff;
			this.init = false;
			this.latched = undefined;
		}
	}

	advance(now: number) {
		const dt = now - this.now;
		this.now = now;
		if (!dt || this.init || !this.enabled) return;
		this.synced = true;
		this.frac += dt;
		if (this.frac < this.interval) return;
		const seconds = Math.floor(this.frac / this.interval);
		this.frac -= seconds * this.interval;
		const h = decode(this.tr >>> 16, 23);
		const m = decode((this.tr >>> 8) & 0xff, 59);
		const s = decode(this.tr & 255, 59);
		const total = h * 3600 + m * 60 + s + seconds;
		this.tr = (bcd(Math.floor(total / 3600) % 24) << 16) | (bcd(Math.floor(total / 60) % 60) << 8) | bcd(total % 60);
		const days = Math.floor(total / 86400);
		if (!days) return;
		const date = new Date(this.dateStart() + days * 86400000);
		const weekday = ((this.dr >>> 13 & 7) - 1 + days) % 7 + 1;
		this.dr = (bcd(date.getUTCFullYear() % 100) << 16) | (weekday << 13)
			| (bcd(date.getUTCMonth() + 1) << 8) | bcd(date.getUTCDate());
	}

	private dateStart() {
		const y = decode(this.dr >>> 16, 99);
		const m = decode((this.dr >>> 8) & 31, 12, 1);
		const d = decode(this.dr & 63, 31, 1);
		const start = Date.UTC(2000 + y, m - 1, d);
		if (!(this.dr & 0xe000) || new Date(start).getUTCDate() !== d) throw Error('RTC 日历日期或星期无效');
		return start;
	}

	read(offset: number, effects: boolean) {
		if (offset >= 0x50 && offset < 0xa0) return this.bkp[(offset - 0x50) / 4];
		switch (offset) {
			case 0:
				if (effects && !(this.cr & 32)) this.latched ??= this.dr;
				return this.tr;
			case 4: {
				const dr = this.latched ?? this.dr;
				if (effects) this.latched = undefined;
				return dr;
			}
			case 8: return this.cr;
			case 12: return 7 | (this.dr >>> 16 ? 16 : 0) | (this.synced && this.enabled ? RSF : 0)
				| (this.init ? INIT : 0) | (this.init && this.enabled ? INITF : 0);
			case 16: return this.pr;
			case 0x24: return 0;
			case 0x28: return (this.pr & 0x7fff) - Math.floor(this.frac / this.interval * ((this.pr & 0x7fff) + 1));
			default: return unknown('RTC', offset);
		}
	}

	write(offset: number, value: number) {
		if (!(this.io.clocks.read(PWR) & 256)) return;
		if (offset >= 0x50 && offset < 0xa0) {
			this.bkp[(offset - 0x50) / 4] = value;
			return;
		}
		if (offset === 0x24) {
			this.key = (value & 255) === 0xca ? 1 : this.key === 1 && (value & 255) === 0x53 ? 2 : 0;
			return;
		}
		if (this.key !== 2) return;
		if (offset === 12) {
			if (!(value & RSF)) this.synced = false;
			const entering = !!(value & INIT);
			if (this.init && !entering) this.frac = 0;
			this.init = entering;
			this.latched = undefined;
			return;
		}
		if (!this.init || !this.enabled) throw Error('RTC 日历写入前须进入 INIT 并等待 INITF');
		switch (offset) {
			case 0:
				only('RTC.TR', value, 0x3f7f7f);
				decode(value >>> 16, 23);
				decode((value >>> 8) & 255, 59);
				decode(value & 255, 59);
				this.tr = value;
				return;
			case 4:
				only('RTC.DR', value, 0xffff3f);
				this.dr = value;
				this.dateStart();
				return;
			case 8: only('RTC.CR', value, 32); this.cr = value; return;
			case 16: only('RTC.PRER', value, 0x7f7fff); this.pr = value; return;
			default: unknown('RTC', offset);
		}
	}

	snapshot() {
		return { 'RTC.TR': this.tr, 'RTC.DR': this.dr, 'RTC.ISR': this.read(12, false),
			'RTC.PRER': this.pr, 'RTC.BKP0R': this.bkp[0] };
	}
}
