import type { Settings } from './config.ts';

export interface Model {
	unit: string;
	periodUs: number;
	readonly value: number;
	stalled?(volts: number, gate: number, config: Settings): boolean;
	advance(seconds: number, volts: number, gate: number, config: Settings): void;
	milliamps(volts: number, gate: number, config: Settings): number | null;
}

// Zero-order hold on each solved interval. expm1 retains precision even
// when another bus on the same board causes a sub-µs sampling interval.
function firstOrder(initial: Settings): Model {
	let output = initial.offset;
	return {
		unit: initial.unit, periodUs: 1000,
		get value() { return output; },
		advance(dt, volts, gate, c) {
			const u = Math.min(1, Math.max(0, volts / c.supplyV)) * gate;
			const steady = c.offset + c.gain * u;
			output += (steady - output) * -Math.expm1(-dt / c.tauS);
		},
		// No electrical load is specified by the transfer function.
		milliamps: () => null,
	};
}

function thermal(initial: number): Model {
	let celsius = initial;
	return {
		unit: '°C', periodUs: 10000,
		get value() { return celsius; },
		advance(dt, volts, gate, c) {
			const power = c.heaterW * (volts / c.supplyV) ** 2 * gate;
			const steady = c.ambientC + power / c.lossWPerC;
			celsius += (steady - celsius) * -Math.expm1(-dt * c.lossWPerC / c.capacityJPerC);
		},
		milliamps: (v, gate, c) => 1000 * c.heaterW * v * gate / c.supplyV ** 2,
	};
}

function motor(): Model {
	// Single quadrant brushed DC motor. SI: N·m/A, V·s/rad, kg·m², N·m·s/rad.
	const k = 0.015, inertia = 1e-5, friction = 2e-5;
	let omega = 0;
	return {
		unit: 'rpm', periodUs: 1000,
		get value() { return omega * 30 / Math.PI; },
		advance(dt, v, gate, c) {
			if (c.stall) {
				omega = 0;
				return;
			}
			// Reverse current is blocked. Coast until back EMF falls below
			// the supply, then integrate the driven segment analytically.
			const threshold = v / k;
			if (omega > threshold) {
				const offset = c.loadNm / friction;
				const coast = inertia / friction * Math.log((omega + offset) / (threshold + offset));
				omega += (omega + offset) * Math.expm1(-Math.min(dt, coast) * friction / inertia);
				if (dt <= coast) {
					omega = Math.max(0, omega);
					return;
				}
				dt -= coast;
				omega = threshold;
			}
			const drive = gate * k / c.resistanceOhm;
			const drag = friction + drive * k;
			const steady = (drive * v - c.loadNm) / drag;
			omega = Math.max(0, omega + (steady - omega) * -Math.expm1(-dt * drag / inertia));
		},
		milliamps: (v, gate, c) => 1000 * gate * Math.max(0, v - k * omega) / c.resistanceOhm,
		stalled: (v, gate, c) => c.stall || (omega === 0 && v * gate > 0 && v * gate * k / c.resistanceOhm <= c.loadNm),
	};
}

function led(): Model {
	let average = 0;
	const milliamps = (v: number, gate: number, c: Settings) =>
		1000 * gate * Math.max(0, v - c.forwardV) / c.resistanceOhm;
	return {
		unit: 'mA', periodUs: 1000,
		get value() { return average; },
		advance(dt, volts, gate, c) {
			average += (milliamps(volts, gate, c) - average) * -Math.expm1(-dt / 0.01);
		},
		milliamps,
	};
}

export function createModel(c: Settings): Model {
	switch (c.kind) {
		case 'firstOrder': return firstOrder(c);
		case 'thermal': return thermal(c.ambientC);
		case 'motor': return motor();
		case 'led': return led();
	}
}
