import type { F429IO } from '../io.ts';
import { only, TICKS, unknown } from './common.ts';

const EOC = 2, STRT = 16, OVR = 32, VBATE = 1 << 22, TSVREFE = 1 << 23;
const SWSTART = 1 << 30;

// RM0090: ADC1_IN18 selects VSENSE or VBAT/4 on F42x. DS9405 table 81
// nominal sensor parameters. Deliberately no chip calibration or noise.
export class Adc1 {
	private readonly io: F429IO;
	private now = 0;
	private sensorReady = Infinity;
	private adcReady = Infinity;
	private temp = 25;
	private vbat = 3.3;
	private vref = 3.3;
	private data = 0;
	private sampled = 0;
	private sr = 0;
	private cr1 = 0;
	private cr2 = 0;
	private ccr = 0;
	private sampleTime = 0;
	private channel = 0;
	private conversions = 0;
	private startedAtMHz = 0;
	next = Infinity;

	constructor(io: F429IO, previous?: Adc1) {
		this.io = io;
		if (previous) this.setAnalog(previous.temp, previous.vbat, previous.vref);
	}

	setAnalog(temperatureC: number, vbat: number, vref: number) {
		if (!(temperatureC >= -40 && temperatureC <= 85 && vbat >= 1.65 && vbat <= 3.6 && vref >= 2.4 && vref <= 3.6))
			throw Error('ADC1 课程输入超出模型范围');
		this.temp = temperatureC;
		this.vbat = vbat;
		this.vref = vref;
	}

	private get enabled() { return !!(this.io.clocks.apb2 & (1 << 8)); }

	irq() {
		if (this.enabled && (this.sr & EOC) && (this.cr1 & 32)) this.io.pend(18);
	}

	private get mhz() { return this.io.clocks.pclk2 / (2 * (((this.ccr >> 16) & 3) + 1)); }

	private start() {
		if (this.channel !== 18 || !(this.ccr & (TSVREFE | VBATE))) throw Error('ADC1 仅支持使能的内部通道 18');
		if (this.now < this.adcReady) throw Error('ADC1 启动尚未稳定');
		if (this.next !== Infinity) throw Error('ADC1 转换尚未完成');
		const mhz = this.mhz;
		if (mhz > 36) throw Error('ADC1 时钟超出模型上限');
		const cycles = [3, 15, 28, 56, 84, 112, 144, 480][(this.sampleTime >> 24) & 7];
		const bat = !!(this.ccr & VBATE);
		if (!bat && (this.now < this.sensorReady || cycles / mhz < 10))
			throw Error('ADC1 片内温度传感器需 10 µs 启动及至少 10 µs 采样');
		const volts = bat ? this.vbat / 4 : 0.76 + (this.temp - 25) * 0.0025;
		this.sampled = Math.round(volts * 4095 / this.vref);
		this.startedAtMHz = mhz;
		this.sr |= STRT;
		this.next = this.now + Math.ceil((cycles + 12) * TICKS / mhz);
	}

	advance(now: number) {
		this.now = now;
		if (this.next === Infinity) return;
		if (!this.enabled || this.mhz !== this.startedAtMHz) throw Error('ADC1 不支持转换中停钟或变频');
		if (this.next > now) return;
		this.next = Infinity;
		if (this.sr & EOC) this.sr |= OVR;
		this.sr |= EOC;
		this.data = this.sampled << (this.cr2 & (1 << 11) ? 4 : 0);
		this.conversions++;
		this.irq();
	}

	read(offset: number, effects: boolean) {
		if (!this.enabled) return 0;
		switch (offset) {
			case 0: case 0x300: return this.sr;
			case 4: return this.cr1;
			case 8: return this.cr2;
			case 12: return this.sampleTime;
			case 16: case 0x2c: case 0x30: return 0;
			case 0x34: return this.channel;
			case 0x4c:
				if (effects) this.sr &= ~EOC;
				return this.data;
			case 0x304: return this.ccr;
			default: return unknown('ADC1', offset);
		}
	}

	write(offset: number, value: number) {
		if (!this.enabled) return;
		switch (offset) {
			case 0: this.sr &= value; return;
			case 4:
				only('ADC1.CR1', value, 32);
				this.cr1 = value;
				this.irq();
				return;
			case 8:
				only('ADC1.CR2', value, SWSTART | 0xc01);
				if ((value & 1) && !(this.cr2 & 1)) this.adcReady = this.now + 3 * TICKS;
				if (!(value & 1)) this.next = this.adcReady = Infinity;
				this.cr2 = value & ~SWSTART;
				if (value & SWSTART) this.start();
				return;
			case 12: only('ADC1.SMPR1', value, 7 << 24); this.sampleTime = value; return;
			case 16: case 0x2c: case 0x30: only('ADC1 只支持单通道规则转换', value, 0); return;
			case 0x34: only('ADC1.SQR3', value, 31); this.channel = value; return;
			case 0x304:
				only('ADC1.CCR', value, VBATE | TSVREFE | (3 << 16));
				if ((value & TSVREFE) && !(this.ccr & TSVREFE)) this.sensorReady = this.now + 10 * TICKS;
				this.ccr = value;
				return;
			default: unknown('ADC1', offset);
		}
	}

	snapshot() {
		return { 'ADC1.SR': this.sr, 'ADC1.CR1': this.cr1, 'ADC1.CR2': this.cr2, 'ADC1.DR': this.data,
			'ADC1.SQR3': this.channel, 'ADC1.SMPR1': this.sampleTime, 'ADC.CCR': this.ccr, 'ADC1.conversions': this.conversions,
			'ADC1.temperatureC': this.temp, 'ADC1.vbat': this.vbat, 'ADC1.vref': this.vref };
	}
}
