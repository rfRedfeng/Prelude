import { powerModels, regulators } from './power.ts';

// Shared by CircuitIR, the sheet adapter and the component registry. The
// category identifies the pin contract. The model selects the electrical law.
export const analogModels = [
	{ category: 'timer', model: 'NE555', id: 'ti.ne555', mpn: 'NE555', manufacturer: 'TI', footprint: 'DIP-8',
		roles: ['GND', 'TRIG', 'OUT', 'RESET', 'CONT', 'THRES', 'DISCH', 'VCC'] },
	{ category: 'diode', model: 'D', id: 'generic.diode', mpn: 'generic.diode', roles: ['K', 'A'] },
	...regulators.map(({ id, mpn, roles }) => ({ category: 'regulator', model: 'LDO', id, mpn, roles, manufacturer: 'generic', footprint: '3-pin' })),
	...powerModels.map(part => ({ ...part, manufacturer: 'Prelude', footprint: 'virtual' })),
	{ category: 'mosfet', model: 'NMOS', id: 'generic.nmos', mpn: 'N-MOS', roles: ['G', 'S', 'D'] },
	{ category: 'buck', model: 'BUCK', id: 'generic.buck', mpn: 'BUCK', roles: ['VIN', 'GND', 'EN', 'FB', 'SW'] },
	{ category: 'boost', model: 'BOOST', id: 'generic.boost', mpn: 'BOOST', roles: ['VIN', 'GND', 'EN', 'FB', 'SW'] },
	{ category: 'opamp', model: 'OPAMP', id: 'generic.opamp', mpn: 'OPAMP', roles: ['INP', 'INN', 'VCC', 'GND', 'OUT'] },
];
export const circuitKinds = {
	led: 'LED', resistor: 'R', switch: 'SW', npn: 'NPN', capacitor: 'C', inductor: 'L',
	...Object.fromEntries(analogModels.map(m => [m.category, m.model])),
};
const analog = new Set(['L', 'C', 'NPN', ...analogModels.map(m => m.model)]);
export const isAnalog = (model: string) => analog.has(model);
export const hasCircuit = (parts: { model: string }[]) => parts.some(p => p.model === 'R' || isAnalog(p.model));
