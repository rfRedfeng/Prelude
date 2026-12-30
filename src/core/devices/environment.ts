import type { Definition } from '../contracts/index.ts';

export type Input = Definition['inputs'][number] & { value: number };
export interface Variation {
	periodMs: number;
	seed: number;
	ranges: { name: string; min: number; max: number }[];
}

export function validVariation(inputs: Input[], config: Variation) {
	if (!config || !Number.isInteger(config.periodMs) || config.periodMs < 100 || config.periodMs > 3600000
		|| !Number.isInteger(config.seed) || config.seed < 1 || config.seed > 2147483647
		|| !Array.isArray(config.ranges) || config.ranges.length !== inputs.length) {
		return false;
	}
	return inputs.every((field, i) => {
		const range = config.ranges[i];
		return range?.name === field.name && Number.isFinite(range.min) && Number.isFinite(range.max)
			&& range.min >= field.min && range.max <= field.max && range.min <= range.max
			&& [range.min, range.max].every(value => Number.isInteger(value * 10));
	});
}

// Per sensor, per boot. Advance with the emulator clock only. The walk moves
// by at most 10% of each configured span per tick (one decimal resolution).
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
			this.state = config.seed;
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
			const { min, max } = config.ranges[index];
			this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
			const step = Math.max(1, Math.round(max - min));
			const delta = Math.floor(this.state / 4294967296 * (2 * step + 1)) - step;
			const next = Math.round(field.value * 10 + delta) / 10;
			if (!this.apply(field.name, Math.min(max, Math.max(min, next))))
				throw new Error('随机输入未写入模型');
		}
		this.record(simUs);
		this.due += (1 + Math.floor((simUs - this.due) / (config.periodMs * 1000))) * config.periodMs * 1000;
	}
}
