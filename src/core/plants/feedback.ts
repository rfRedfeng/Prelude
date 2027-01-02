import type { Environment, Input } from '../devices/environment.ts';

interface TemperatureSensor {
	inputs: Input[];
	environment: Environment;
}

// Use the model's existing input boundary. A running firmware still has to
// transact on the physical bus to get a measurement. Never inject an ADC,
// register or bus reply. Restore only while we still own the temperature.
export function thermalFeedback(sensor?: TemperatureSensor, randomized = false) {
	const field = sensor?.inputs.find(item => item.name === 'temperature' && item.unit === '°C');
	if (!sensor || !field) throw Error('请选择带温度输入的传感器');
	const { environment, inputs } = sensor;
	if (randomized || environment.events.at(-1)?.mode === 'random') throw Error('温度回授需要先关闭随机波动');
	const original = field.value;
	let count = environment.count, applied = original;
	let active = true, clipped = false, lastUs = -Infinity;
	function owns() {
		if (environment.count !== count || field?.value !== applied) active = false;
		return active;
	}
	const write = (value: number, timeUs: number) => {
		if (field.value === value) return;
		environment.configure(timeUs, inputs.map(f => f === field ? { ...f, value } : f));
		count = environment.count;
		applied = value;
	};
	const send = (value: number, timeUs: number) => {
		if (!owns() || timeUs - lastUs < 10000) return;
		if (!Number.isFinite(value) || !Number.isFinite(timeUs) || timeUs < 0) throw Error('无效的温度回授');
		clipped = value < field.min || value > field.max;
		write(Math.min(field.max, Math.max(field.min, value)), timeUs);
		lastUs = timeUs;
	};
	send.restore = () => {
		if (owns() && Number.isFinite(lastUs)) write(original, lastUs);
		active = false;
	};
	return Object.defineProperties(send, {
		active: { get: owns },
		clipped: { get: () => clipped },
	}) as typeof send & { readonly active: boolean; readonly clipped: boolean };
}
