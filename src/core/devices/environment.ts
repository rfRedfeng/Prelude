import type { Definition } from '../contracts/index.ts';

export type Input = Definition['inputs'][number] & { value: number };
export interface Variation {
	periodMs: number;
	// Older recorded runs can still supply their original sequence.
	seed?: number;
	ranges: { name: string; min: number; max: number; maxStep?: number }[];
}

export function validVariation(inputs: Input[], config: Variation) {
	if (!config || !Number.isInteger(config.periodMs) || config.periodMs < 100 || config.periodMs > 3600000
		|| (config.seed !== undefined && (!Number.isInteger(config.seed) || config.seed < 1 || config.seed > 2147483647))
		|| !Array.isArray(config.ranges) || config.ranges.length !== inputs.length) {
		return false;
	}
	return inputs.every((field, i) => {
		const range = config.ranges[i];
		return range?.name === field.name && Number.isFinite(range.min) && Number.isFinite(range.max)
			&& range.min >= field.min && range.max <= field.max && range.min <= range.max
			&& (range.maxStep === undefined || (Number.isFinite(range.maxStep) && range.maxStep >= 0
				&& range.maxStep <= field.max - field.min && Number.isInteger(range.maxStep * 10)))
			&& [range.min, range.max].every(value => Number.isInteger(value * 10));
	});
}

// Draw a nonzero movement from the allowed tenths on either side of the
// current value. Sampling inside the bounds avoids sticking at a limit.
// Keep fractional manual inputs (e.g. 1013.25 hPa) within the exact step.
function move(value: number, min: number, max: number, maxStep: number, draw: number) {
	const size = Math.round(maxStep * 10);
	const down = Math.min(size, Math.floor((value - min) * 10 + 1e-8));
	const up = Math.min(size, Math.floor((max - value) * 10 + 1e-8));
	if (down + up <= 0) {
		if (size === 0 || min === max) return value;
		return value - min >= max - value ? min : max;
	}
	const pick = Math.floor(draw * (down + up));
	const delta = pick - down + (pick >= down ? 1 : 0);
	return Math.max(min, Math.min(max, Number((value + delta / 10).toFixed(10))));
}

// Per sensor, per boot. Advance with the emulator clock only.
export class Environment {
	private state = 1;
	private due = 0;
	private config?: Variation;
	private inputs: Input[];
	private apply: (name: string, value: number) => boolean;
	count = 0;
	events: { simUs: number; values: Record<string, number>; mode: string; config?: Variation }[] = [];

	constructor(inputs: Input[], apply: (name: string, value: number) => boolean) {
		this.inputs = inputs;
		this.apply = apply;
	}

	private record(simUs: number, config?: Variation) {
		this.count++;
		const values = Object.fromEntries(this.inputs.map(field => [field.name, field.value]));
		this.events.push({ simUs, mode: this.config ? 'random' : 'manual', values, config });
		if (this.events.length > 512)
			this.events.shift();
	}

	configure(simUs: number, manual: Input[], config?: Variation) {
		if (config && !validVariation(manual, config))
			throw new Error('随机输入配置超出模型范围');
		this.config = config;
		if (config) {
			this.state = config.seed ?? Math.floor(Math.random() * 4294967296);
			this.due = simUs + config.periodMs * 1000;
		}
		for (const [index, field] of manual.entries()) {
			const range = config?.ranges[index] ?? field;
			if (!this.apply(field.name, Math.min(range.max, Math.max(range.min, field.value))))
				throw new Error('环境输入未写入模型');
		}
		this.record(simUs, config);
	}

	advance(simUs: number) {
		const config = this.config;
		if (!config || simUs < this.due)
			return;
		for (const [index, field] of this.inputs.entries()) {
			const { min, max, maxStep } = config.ranges[index];
			this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
			const draw = this.state / 4294967296;
			// Preserve the old walk for recordings made before per-field steps.
			const step = Math.max(1, Math.round(max - min));
			const delta = Math.floor(draw * (2 * step + 1)) - step;
			const next = maxStep === undefined ? Math.round(field.value * 10 + delta) / 10
				: move(field.value, min, max, maxStep, draw);
			if (!this.apply(field.name, Math.min(max, Math.max(min, next))))
				throw new Error('随机输入未写入模型');
		}
		this.record(simUs);
		this.due += (1 + Math.floor((simUs - this.due) / (config.periodMs * 1000))) * config.periodMs * 1000;
	}
}
