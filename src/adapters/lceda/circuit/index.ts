import type { CircuitIR, CircuitModels, RuntimePart, Identity } from '../../../core/circuit/index.ts';
import { modelTerminals, validateCircuit } from '../../../core/circuit/index.ts';

interface PagePart extends RuntimePart {
	id: string;
	x: number;
	y: number;
	physical?: Record<string, string>;
}

export interface CircuitSource {
	symbolId: string;
	x: number;
	y: number;
	physical: Record<string, string | null>;
}

// Accept the already bound connectivity from either page reader. Symbol
// coordinates and manual model-to-symbol remaps never enter the solver.
export function fromBoard(board: { parts: PagePart[]; omitted?: Identity[] }, models: CircuitModels, volts = 3.3) {
	const sources = new Map<string, CircuitSource>();
	const input: CircuitIR = {
		version: 1,
		supply: { power: '3V3', ground: 'GND', volts },
		parts: board.parts.map(part => {
			const { uid, ref, profile, ohms, farads, henries, beta } = part;
			const model = models.definition(profile);
			const pins = modelTerminals(model);
			const physical = Object.fromEntries(pins.map(({ key, index }) => [
				key, part.physical ? part.physical[index] ?? null : String(index),
			]));
			sources.set(uid, { symbolId: part.id, x: part.x, y: part.y, physical });
			const terminals = Object.fromEntries(pins.map(({ key, index }) => {
				const net = part.nets[index];
				return [key, net?.startsWith('\0') ? null : net];
			}));
			return {
				uid, ref, profile, version: model.version, terminals,
				...(part.power && { power: { ...part.power } }),
				...(ohms !== undefined && { ohms }),
				...(farads !== undefined && { farads }),
				...(henries !== undefined && { henries }),
				...(beta !== undefined && { beta }),
			};
		}),
		omitted: (board.omitted ?? []).map(({ uid, ref }) => ({ uid, ref })),
	};
	return { circuit: validateCircuit(input, models), sources };
}
