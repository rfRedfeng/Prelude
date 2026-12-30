import type { Definition } from '../contracts/index.ts';
import type { ModelEnvironment } from './index.ts';

export function installPassives({ registry, registerDevice: register }: ModelEnvironment) {
	function passive(id: string, category: string, driver: string, match: Definition['match'], roles: string[]) {
		register({
			id,
			category,
			driver,
			match,
			version: 1,
			$schema: '../sensor.schema.json',
			bus: { kind: 'pins' },
			pins: roles.map((role, i) => ({ role, number: String(i + 1), label: ['led', 'npn'].includes(category) ? role : String(i + 1) })),
			inputs: category === 'capacitor' ? [{ name: 'farads', unit: 'F', min: 1e-12, max: 0.01, initial: 1e-10 }] : category === 'resistor' ? [{ name: 'ohms', unit: 'Ω', min: 0, max: 1e8, initial: 0 }] : [],
		});
	}
	passive('xinglight.green', 'led', 'display.led', { lcsc: 'C2856703', mpn: 'XL-1005UGC', manufacturer: 'XINGLIGHT', footprint: 'LED0402-RD_GREEN' }, ['K', 'A']);
	passive('bzcn.tsa016', 'switch', 'contact.switch', { lcsc: 'C2888427', mpn: 'TSA016A2518A', manufacturer: 'BZCN', footprint: 'KEY-SMD_4P-L4.2-W3.4-P2.15-LS4.5-TL' }, ['A', 'A2', 'B', 'B2']);
	for (const [lcsc, mpn] of [['C23138', '0603WAF3300T5E'], ['C25804', '0603WAF1002T5E']])
		passive(`royal.${lcsc}`, 'resistor', 'circuit.resistor', { lcsc, mpn, manufacturer: 'UNI-ROYAL', footprint: 'R0603' }, ['P', 'N']);
	passive('generic.resistor', 'resistor', 'circuit.resistor', { mpn: 'generic.resistor', manufacturer: 'generic', footprint: '2-pin' }, ['P', 'N']);

	passive('yageo.C14663', 'capacitor', 'circuit.capacitor', { lcsc: 'C14663', mpn: 'CC0603KRX7R9BB104', manufacturer: 'YAGEO', footprint: 'C0603' }, ['P', 'N']);
	passive('generic.capacitor', 'capacitor', 'circuit.capacitor', { mpn: 'generic.capacitor', manufacturer: 'generic', footprint: '2-pin' }, ['P', 'N']);
	registry.registerCategory('npn', { ports: ['B', 'E', 'C'], view: 'original' });
	const npn = () => ({ transact: () => ({ beta: 100 }) });
	registry.registerDriver('circuit.npn', npn);
	passive('onsemi.mmbt3904', 'npn', 'circuit.npn', { lcsc: 'C81464', mpn: 'MMBT3904LT1G', manufacturer: 'onsemi', footprint: 'SOT-23' }, ['B', 'E', 'C']);
}
