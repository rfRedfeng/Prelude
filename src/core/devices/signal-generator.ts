import type { DeviceDriver } from '../api/index.ts';
import type { RuntimePart } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';
import type { ModelEnvironment } from '../registry/index.ts';
import type { Peripherals } from '../runtime/peripherals.ts';
import type { Branch, CircuitSolver } from '../solver/index.ts';

export const generatorProfile = 'prelude.signal-generator.v1';

export const generatorFields = [
	{ name: 'lowV', unit: 'V', min: 0, max: 3.3, initial: 0 },
	{ name: 'highV', unit: 'V', min: 0, max: 3.3, initial: 3.3 },
	{ name: 'frequencyHz', unit: 'Hz', min: 1, max: 10000, initial: 1000 },
	{ name: 'dutyPercent', unit: '%', min: 1, max: 99, initial: 50 },
	{ name: 'pulseUs', unit: 'µs', min: 1, max: 10000000, initial: 1000 },
	{ name: 'outputOhms', unit: 'Ω', min: 1, max: 1000000, initial: 50 },
] as const;

export type GeneratorMode = 'off' | 'dc' | 'pwm' | 'pulse';
export type GeneratorConfig = { mode: GeneratorMode } & Record<typeof generatorFields[number]['name'], number>;
const modes = ['off', 'dc', 'pwm', 'pulse'];

export const generatorDefaults: Readonly<GeneratorConfig> = Object.freeze({
	mode: 'off', lowV: 0, highV: 3.3, frequencyHz: 1000, dutyPercent: 50, pulseUs: 1000, outputOhms: 50,
});

const definition: Definition = {
	id: generatorProfile, version: 1, category: 'source', driver: generatorProfile,
	match: { manufacturer: 'Prelude', mpn: '信号发生器', footprint: 'virtual' },
	bus: { kind: 'pins' },
	pins: [{ number: '1', label: 'OUT', role: 'OUT' }, { number: '2', label: 'GND', role: 'GND' }],
	inputs: generatorFields.map(field => ({ ...field })),
};

export function generatorConfig(value: unknown): GeneratorConfig {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('缺少信号发生器配置');
	const raw = value as Record<string, unknown>;
	if (Object.keys(raw).length !== generatorFields.length + 1 || typeof raw.mode !== 'string' || !modes.includes(raw.mode))
		throw new Error('信号发生器模式或参数无效');
	const answer: GeneratorConfig = { ...generatorDefaults, mode: raw.mode as GeneratorMode };
	for (const { name, min, max, unit } of generatorFields) {
		const n = raw[name];
		if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
			throw new Error(`${name} 的范围是 ${min}～${max} ${unit}`);
		answer[name] = n;
	}
	if (answer.lowV > answer.highV)
		throw new Error('低电平应小于或等于高电平');
	return answer;
}

export class SignalGenerator {
	private config: GeneratorConfig = { ...generatorDefaults };
	private changed = true;
	private triggered = false;
	private pulseStart?: number;
	private pwmStart = 0;
	private targetV: number | null = null;
	private resistance = generatorDefaults.outputOhms;
	private volts: number | null = null;
	private edges = 0;
	next = Infinity;

	readonly ref: string;
	readonly out: string;
	readonly ground: string;
	private readonly mhz: number;

	constructor(ref: string, out: string, ground: string, mhz: number) {
		this.ref = ref;
		this.out = out;
		this.ground = ground;
		this.mhz = mhz;
	}

	get queued() { return this.changed || this.triggered; }
	get connected() { return this.ground === 'GND' && !!this.out && !this.out.startsWith('\0'); }

	configure(value: unknown) {
		const next = generatorConfig(value);
		if (JSON.stringify(this.config) !== JSON.stringify(next)) {
			this.config = next;
			this.changed = true;
			this.triggered = false;
		}
	}

	trigger() {
		if (this.config.mode !== 'pulse') throw new Error('请先选择单次脉冲模式');
		this.triggered = true;
	}

	set(name: string, value: string | number | boolean) {
		if (name === 'trigger' && value === true) this.trigger();
		else if (Object.hasOwn(this.config, name)) this.configure({ ...this.config, [name]: value });
		else return false;
		return true;
	}

	private level(now: number) {
		const { mode, lowV, highV, frequencyHz, dutyPercent, pulseUs } = this.config;
		this.next = Infinity;
		if (!this.connected || mode === 'off') return null;
		if (mode === 'dc') return highV;
		if (mode === 'pulse') {
			const end = this.pulseStart === undefined ? now : this.pulseStart + Math.round(pulseUs * this.mhz);
			if (end <= now) return lowV;
			this.next = end;
			return highV;
		}
		if (highV === lowV) return highV;
		const period = Math.round(1e6 * this.mhz / frequencyHz);
		const width = Math.round(period * dutyPercent / 100);
		if (width < 1 || width >= period) throw new Error('方波脉宽低于仿真时钟分辨率');
		const phase = (now - this.pwmStart) % period;
		this.next = now + (phase < width ? width - phase : period - phase);
		return phase < width ? highV : lowV;
	}

	observe(now: number) {
		if (this.changed) {
			this.changed = false;
			this.pwmStart = now;
			this.pulseStart = undefined;
		}
		if (this.triggered) {
			this.triggered = false;
			this.pulseStart = now;
		}
		const next = this.level(now);
		const changed = next !== this.targetV || this.resistance !== this.config.outputOhms;
		if (next !== this.targetV && next !== null && this.targetV !== null) this.edges++;
		this.targetV = next;
		this.resistance = this.config.outputOhms;
		return changed;
	}

	stamp(branches: Branch[]) {
		if (this.targetV !== null)
			branches.push({ a: this.out, b: this.ground, drop: this.targetV, r: this.resistance });
	}

	sample(_now: number, network: CircuitSolver) {
		this.volts = this.connected ? network.voltage(this.out, this.ground) : null;
	}

	snapshot() {
		return {
			config: { ...this.config }, connected: this.connected, driveV: this.targetV, volts: this.volts,
			ma: this.targetV === null || this.volts === null ? null : (this.targetV - this.volts) * 1000 / this.resistance,
			edges: this.edges,
		};
	}

	stop() {
		this.targetV = this.volts = null;
		this.next = Infinity;
		this.triggered = this.changed = false;
	}
}

export function mountGenerator(bus: Peripherals, part: RuntimePart, mhz: number, config?: GeneratorConfig) {
	const generator = new SignalGenerator(part.ref, part.nets[1], part.nets[2], mhz);
	if (config) generator.configure(config);
	bus.install(part.uid, generator);
	return generator;
}

export function installGenerator(models: ModelEnvironment, drivers?: Map<string, DeviceDriver>) {
	models.registry.registerCategory('source', { ports: ['OUT', 'GND'], view: 'original' });
	models.registry.registerDriver(generatorProfile, mountGenerator);
	models.registerDevice(definition);
	drivers?.set(generatorProfile, {
		install({ bus, part, mhz }) {
			const generator = mountGenerator(bus, part, mhz);
			return { set: (name, value) => generator.set(name, value), observe: () => generator.snapshot() };
		},
	});
}
