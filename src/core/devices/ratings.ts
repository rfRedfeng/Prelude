import type { CircuitModel } from '../circuit/types.ts';

// Only a known pair of terminals can have a rating. A NET is an equipotential
// label, never a rated component. Use the model pins after package mapping.
export function ratingPins(model: CircuitModel): [number, number] | undefined {
	if (model.category === 'net' || model.category === 'rail') return;
	if (model.category === 'mosfet') return [3, 2]; // VDS
	if (model.category === 'npn') return [3, 2]; // VCE
	if (model.pins.length === 2) return [1, 2];
	const pin = (pattern: RegExp) => model.pins.find(p => pattern.test(p.role))?.number;
	const plus = pin(model.category === 'regulator' ? /^IN$/ : /^(?:VDD|VCC|VIN|VBUS|3V3)\d*$/);
	const minus = pin(/^(?:GND|VSS)\d*$/);
	if (plus && minus) return [Number(plus), Number(minus)];
}

// Reverse tests are directional. The solver must expose the relevant branch.
// A low-side output sinking load current is not reverse current into VDD.
const reversePaths = new Map([
	['mcu', 'GPIO → VDD（每个高侧输出或上拉）'],
	['highside', 'SW → VIN'], ['buck', 'SW → VIN'],
]);
export function reversePath(category: string) {
	return reversePaths.get(category);
}

export function reverseRating(value: unknown, category: string) {
	if (value === undefined) return {};
	if (!reversePath(category)) throw Error('此模型没有可测的芯片反向电流通路');
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
		throw Error('允许倒灌电流应为非负数，留空表示未指定');
	return { maxReverseMa: value };
}

export function rating(value: unknown, pair?: [number, number]) {
	if (value === undefined) return {};
	if (!pair) throw Error('此模型没有可设耐压的端子对');
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
		throw Error('耐压上限需要填写正数，留空表示未指定');
	return { maxVolts: value };
}
