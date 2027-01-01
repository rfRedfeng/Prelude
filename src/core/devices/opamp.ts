import type { RuntimePart } from '../circuit/types.ts';
import type { Branch } from '../solver/solver.ts';
import { voltages } from '../../sensor-sdk/nodal.mjs';
import { path, type Path } from './analog.ts';

const gain = 10000;
const resistance = 10;

// Single-supply amplifier. The dependent source and its feedback network
// are solved simultaneously. A rail clamp replaces the linear equation
// only when the internal output voltage is outside the supply interval.
export class OpAmp {
	readonly part: RuntimePart;
	readonly paths: Path[];
	readonly control;
	constructor(p: RuntimePart) {
		this.part = p;
		this.paths = [path(p, 3, 5, resistance, 'VCC → OUT'), path(p, 5, 4, resistance, 'OUT → GND')];
		this.control = { out: p.nets[5], plus: p.nets[1], minus: p.nets[2], scale: gain / resistance };
	}
	drive(v: Map<string, number>) {
		const { plus, minus } = this.control;
		return gain * (v.get(plus)! - v.get(minus)!);
	}
	// Refer sourced and sunk charge to the correct physical supply pins.
	output(v: Map<string, number>, clamp: number) {
		const [, , , supply, , out] = this.part.nets;
		const rail = v.get(supply)!;
		const emf = clamp < 0 ? 0 : clamp > 0 ? rail : this.drive(v);
		if (emf >= v.get(out)!) return { ...this.paths[0], drop: rail - emf };
		return { ...this.paths[1], drop: emf };
	}
}

export function solveAmplifiers(devices: OpAmp[], fixed: Map<string, number>, nodes: Set<string>,
	parts: Branch[], sources: { a: string; b: string; amps: number }[], controls: import('../solver/power-stage.ts').Control[] = []) {
	const clamps = devices.map((): number => 0);
	const drawing = devices.map(() => false);
	for (let n = 0; n < 8 * devices.length + 4; n++) {
		const control = [...controls];
		const active = [...parts];
		for (const [i, amp] of devices.entries()) {
			if (!clamps[i]) {
				control.push(amp.control);
				// In the linear sourcing region return the output charge
				// through VCC, so a finite upstream supply sees this load.
				if (drawing[i]) {
					const [, , , vcc, ground, out] = amp.part.nets;
					control.push({ ...amp.control, out: vcc, scale: -amp.control.scale },
						{ out: vcc, plus: out, minus: ground, scale: 1 / resistance });
				}
			}
			active.push(amp.paths[clamps[i] > 0 ? 0 : 1]);
		}
		const v = voltages(fixed, nodes, active, sources, control);
		let stable = true;
		for (const [i, amp] of devices.entries()) {
			const raw = amp.drive(v);
			const rail = v.get(amp.part.nets[3])!;
			const clamp = raw < -1e-8 ? -1 : raw > rail + 1e-8 ? 1 : 0;
			const sourcing = !clamp && !fixed.has(amp.part.nets[3]) && raw - v.get(amp.part.nets[5])! > 1e-8;
			if (sourcing !== drawing[i]) {
				drawing[i] = sourcing;
				stable = false;
			}
			if (clamp !== clamps[i]) {
				// On leaving saturation, visit the linear region before the opposite rail.
				clamps[i] = clamps[i] ? 0 : clamp;
				stable = false;
				break;
			}
		}
		if (stable) return { v, paths: devices.map((amp, i) => amp.output(v, clamps[i])) };
	}
	throw Error('运放工作点不收敛，请检查反馈方向、供电和输出负载');
}
