import { readFileSync } from 'node:fs';
import process from 'node:process';

// Synthetic seven-part schematic. Pin order and reference names need not
// match the lab board. Only electrical net names determine connectivity.
export function fixture() {
	const parts = [];
	const components = {};
	const wires = [[[10, 10, 40, 10, 40, 10, 40, 20], 'A']];
	function add(ref, mpn, nets, names, Value) {
		const uid = `instance-${ref}`;
		const x = parts.length * 100;
		const pins = nets.map((net, i) => [String(i + 1), names?.[i] || String(i + 1), x + i * 10, 10]);
		parts.push({ uid, pos: [ref, x, 10, pins] });
		components[uid] = {
			props: { 'Designator': ref, 'Manufacturer Part': mpn, Value },
			pinInfoMap: Object.fromEntries(pins.map(([number, name], i) => [number, { number, name, net: nets[i] }])),
		};
	}
	add('U9', 'ESP32-C3-WROOM-02-N4', ['3V3', '3V3', 'A', 'B', '', '', '', '', 'GND', '', '', '', '', '', '', '', '', 'key', 'GND'], '3V3 EN IO4 IO5 IO6 IO7 IO8 IO9 GND IO10 RXD TXD IO18 IO19 IO3 IO2 IO1 IO0 EP'.split(' '));
	add('K1', 'TSA016A2518A', ['3V3', '', 'key', '']);
	add('R9', '0603WAF1002T5E', ['GND', 'key'], null, '10kΩ');
	add('R1', '0603WAF3300T5E', ['L1', 'A'], null, '330Ω');
	add('D7', 'XL-1005UGC', ['GND', 'L1'], ['K', 'A']);
	add('R2', '0603WAF3300T5E', ['L2', 'B'], null, '330Ω');
	add('D3', 'XL-1005UGC', ['GND', 'L2'], ['K', 'A']);
	return { components, parts, wires };
}

export function snapshot() {
	return JSON.parse(readFileSync(process.env.COSIM_PAGE)).value;
}

export function symbols(page) {
	return page.parts.map(({ uid, pos: [ref, x, y, pins] }) => ({
		id: `id-${uid}`,
		uid,
		ref,
		x,
		y,
		rotation: 90,
		mirror: true,
		pins: pins.map(([number, , x, y]) => ({ number, x, y })),
	}));
}

export const part = (page, ref) => Object.values(page.components).find(c => c.props.Designator === ref);
export const pin = (page, ref, n) => Object.values(part(page, ref).pinInfoMap).find(p => String(p.number) === String(n));
