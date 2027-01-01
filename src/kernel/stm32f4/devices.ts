import type { F429IO } from './io.ts';
import type { Registers } from './devices/common.ts';
import { Usart1 } from './devices/usart.ts';
import { Timer3 } from './devices/timer.ts';
import { Adc1 } from './devices/adc.ts';
import { Calendar, Watchdog } from './devices/slow.ts';

const TIM3 = 0x40000400, RTC = 0x40002800, IWDG = 0x40003000;
const USART1 = 0x40011000, ADC1 = 0x40012000;

// Each assembled CPU owns one peripheral set. No board, UI or process-wide clock.
export class F429Devices {
	private readonly io: F429IO;
	private readonly serial: Usart1;
	private readonly timer: Timer3;
	private readonly watchdog: Watchdog;
	private readonly rtc: Calendar;
	private readonly adc: Adc1;
	private now: number;

	constructor(io: F429IO, previous?: F429Devices, now = 0) {
		this.io = io;
		this.now = now;
		if (previous) io.clocks.watchdogReset(previous.io.clocks);
		this.serial = new Usart1(io);
		this.timer = new Timer3(io, now);
		this.watchdog = new Watchdog(io);
		this.rtc = new Calendar(io, now, previous?.rtc);
		this.adc = new Adc1(io, previous?.adc);
		this.advance(now);
		io.afterIrq = irq => {
			if (irq === 18) this.adc.irq();
			if (irq === 29) this.timer.irq();
			if (irq === 37) this.serial.irq();
		};
		io.alternate = (pin, af) => {
			if (pin === 9 && af === 7) return this.serial.output;
			if ((pin === 16 || pin === 17) && af === 2) return this.timer.output(pin - 16);
		};
	}

	private block(addr: number): Registers | undefined {
		switch (addr & ~0x3ff) {
			case TIM3: return this.timer;
			case RTC: return this.rtc;
			case IWDG: return this.watchdog;
			case USART1: return this.serial;
			case ADC1: return this.adc;
		}
	}

	handles(addr: number) { return !!this.block(addr); }

	private access(addr: number, width: number, data?: number) {
		const block = this.block(addr);
		if (!block || ![1, 2, 4].includes(width) || addr % width)
			throw Error('F429 外设地址或宽度不支持 0x' + addr.toString(16));
		const offset = addr & 0x3fc;
		const shift = (addr & 3) * 8;
		const mask = width === 4 ? 0xffffffff : (1 << (width * 8)) - 1;
		if (data === undefined)
			return ((block.read(offset, true) >>> shift) & mask) >>> 0;
		const partial = width === 4 ? 0 : block.read(offset, false) & ~(mask << shift);
		block.write(offset, (partial | ((data & mask) << shift)) >>> 0);
		return 0;
	}

	read(addr: number, width: number) { return this.access(addr, width); }
	write(addr: number, width: number, value: number) { this.access(addr, width, value); }

	advance(now: number) {
		if (now < this.now || !Number.isSafeInteger(now))
			throw Error('F429 外设时间倒退或越界');
		this.now = now;
		const serial = this.serial.advance(now);
		const timer = this.timer.advance(now);
		this.adc.advance(now);
		this.rtc.advance(now);
		this.watchdog.advance(now);
		return serial || timer;
	}

	sample(now: number) {
		this.serial.sample(now);
		this.rtc.sample();
		this.watchdog.sample(now);
	}

	get next() { return Math.min(this.serial.next, this.timer.next, this.adc.next, this.watchdog.next); }
	get resetRequested() { return this.watchdog.expired; }
	capturePins(values: ReadonlyMap<number, number | null>, reference: number) { this.adc.capturePins(values, reference); }
	setAnalog(temperatureC: number, vbat = 3.3, vref = 3.3) { this.adc.setAnalog(temperatureC, vbat, vref); }
	uart() { return this.serial.drain(); }
	snapshot(): Record<string, number> {
		return { ...this.serial.snapshot(), ...this.timer.snapshot(), ...this.watchdog.snapshot(),
			...this.rtc.snapshot(), ...this.adc.snapshot() };
	}
}
