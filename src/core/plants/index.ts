import type { PlantConfig } from './config.ts';
import { resolveConfig } from './config.ts';
import { controller, direction } from './control.ts';
import { createModel } from './models.ts';

export { plantDefaults, plantProfiles, plantRanges, targetRanges } from './config.ts';
export type { PlantConfig, ControlMode, PlantKind } from './config.ts';
export { thermalFeedback } from './feedback.ts';

export interface PlantReading {
	timeUs: number;
	value: number;
	unit: string;
	duty: number;
	ma: number | null;
	stalled: boolean;
	floating: boolean;
	saturated: boolean;
}

// Per-run observer. It consumes settled drive samples, never schedules work
// on the host, stamps a new load, or drives a pin on the user's schematic.
export function createPlant(config: PlantConfig, feedback?: (value: number, timeUs: number) => void) {
	let c = resolveConfig(config);
	const model = createModel(c);
	const period = model.periodUs;
	let control = controller();
	let now = -1, next = Infinity, voltage = 0, gate = 1;

	function startControl() {
		control = controller();
		if (c.mode === 'firmware') {
			gate = 1;
			next = Infinity;
		}
		else {
			gate = control(model.value, 0, c);
			next = now + period;
		}
	}

	function update(patch: Partial<PlantConfig>) {
		if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('实验参数无效');
		if (Object.hasOwn(patch, 'kind') && patch.kind !== c.kind) throw Error('切换实验对象需要重新采样');
		const revised = resolveConfig({ ...c, ...patch });
		if (revised.unit !== c.unit) throw Error('更改单位后请重新采集，避免混用不同单位的读数');
		const restart = c.mode !== revised.mode || c.ki !== revised.ki || direction(c) !== direction(revised);
		c = revised;
		if (now >= 0 && restart) startControl();
	}

	function sample(timeUs: number, volts: number | null): PlantReading {
		if (!Number.isFinite(timeUs) || timeUs < 0 || timeUs > Number.MAX_SAFE_INTEGER || timeUs < now)
			throw Error('实验采样时间无效或倒退，请重置实验');
		if (volts !== null && (!Number.isFinite(volts) || Math.abs(volts) > 1e6))
			throw Error('实验驱动电压无效');
		if (now < 0) {
			now = timeUs;
			startControl();
		}
		// Split only at control deadlines, independent of the UI refresh
		// rate and of GPIO events on other nets. Reject unbounded work.
		if (timeUs - next >= period * 100000) throw Error('实验采样跨度过大，请缩短仿真步长');
		while (next <= timeUs) {
			model.advance((next - now) / 1e6, voltage, gate, c);
			gate = control(model.value, period / 1e6, c);
			now = next;
			next += period;
		}
		// Hold the previous sample until the new edge, including its
		// entire on-time. The current sample only affects future motion.
		model.advance((timeUs - now) / 1e6, voltage, gate, c);
		now = timeUs;
		voltage = Math.max(0, volts ?? 0);
		const duty = c.mode === 'firmware' ? Math.min(1, voltage / c.supplyV) : gate;
		feedback?.(model.value, now);
		return {
			timeUs, value: model.value, unit: model.unit, duty,
			ma: model.milliamps(voltage, gate, c),
			stalled: model.stalled?.(voltage, gate, c) ?? false,
			floating: volts === null, saturated: (c.mode === 'pi' || c.mode === 'pid') && (gate === 0 || gate === 1),
		};
	}
	return { sample, update };
}
