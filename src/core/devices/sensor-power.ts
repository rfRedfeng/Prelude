import type { RuntimePart } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';
import { terminal } from './wiring.ts';

// Approximate the documented current at the simulator's nominal 3.3 V by
// a passive load. Stamp the actual local supply nets, never the GPIO nets.
// See docs/manual/sensor-power.md for operating conditions and limitations.
export function sensorSupply(part: RuntimePart, definition: (id: string) => Definition,
	target: { readonly supplyUa?: number }, positive = 'VDD') {
	let ua = target.supplyUa;
	if (ua === undefined) return;
	const resistance = (current: number) => {
		if (!(current > 0) || !Number.isFinite(current)) throw Error(part.ref + ' · 供电电流参数无效');
		return 3.3e6 / current;
	};
	const a = terminal(part, positive, definition);
	const b = terminal(part, 'GND', definition);
	let branch = { a, b, r: resistance(ua), drop: 0 };
	return {
		positive,
		get branch() { return branch; },
		refresh() {
			const current = target.supplyUa;
			if (current === ua || current === undefined) return false;
			ua = current;
			branch = { a, b, r: resistance(ua), drop: 0 };
			return true;
		},
	};
}
