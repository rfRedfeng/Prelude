import { fixture, part, pin } from './fixture.mjs';

// Synthetic source, including the same GPIO numbers on two independent MCUs.
// IO5 → R1 → IO6 with R9 to GND. IO7 and IO4 each drive their own LED.
export function dualBoard({ reverse = false, series = '1k', load = '10k', wire = true, conflict = false, capacitor } = {}) {
	const page = fixture();
	page.parts = page.parts.filter(p => p.pos[0] !== 'K1');
	delete page.components['instance-K1'];
	function add(ref, copy) {
		const template = structuredClone(page.parts.find(p => p.pos[0] === copy));
		template.uid = `instance-${ref}`;
		template.pos[0] = ref;
		page.parts.push(template);
		const c = structuredClone(part(page, copy));
		c.props.Designator = ref;
		page.components[template.uid] = c;
	}
	add('IC8', 'U9');
	add('R3', 'R1');
	if (capacitor) {
		add('C1', 'R1');
		const cap = part(page, 'C1');
		cap.props = { 'Designator': 'C1', 'Manufacturer Part': 'test MLCC' };
	}
	if (reverse)
		page.parts.reverse();
	const endpoints = new Map();
	page.wires = [];
	function place(ref, x, y, nets, value) {
		const c = part(page, ref);
		const p = page.parts.find(p => p.pos[0] === ref);
		c.props.Device = `device-${p.uid}`;
		c.props.Symbol = `symbol-${p.uid}`;
		if (value)
			c.props.Value = value;
		p.pos[1] = x;
		p.pos[2] = y;
		const chip = p.pos[3].length > 2;
		for (const pad of p.pos[3]) {
			const n = Number(pad[0]);
			const net = nets[n] || '';
			pin(page, ref, n).net = net;
			const left = chip ? n <= 9 : n === 1;
			pad[2] = x + (left ? -1 : 1) * (chip ? 40 : 20);
			pad[3] = y + (chip ? (left ? 5 - n : n - 14) * 10 : 0);
			if (net === '3V3' || net === 'GND') {
				page.wires.push([[pad[2], pad[3], pad[2] + (left ? -30 : 30), pad[3]], net]);
			}
			else if (net) {
				if (!endpoints.has(net))
					endpoints.set(net, []);
				endpoints.get(net).push(pad.slice(2));
			}
		}
	}
	const power = { 1: '3V3', 2: '3V3', 9: 'GND', 19: 'GND' };
	place('U9', 130, 110, { ...power, 4: 'tx' });
	const mirror = conflict ? 'tx' : 'mirror';
	place('IC8', 690, 110, { ...power, 5: 'rx', 6: mirror, 3: 'long' });
	place('R1', 345, 200, { 1: 'tx', 2: wire ? 'rx' : '' }, series);
	place('R9', 510, 200, { 1: 'rx', 2: 'GND' }, load);
	if (capacitor)
		place('C1', 570, 240, { 1: 'rx', 2: 'GND' }, capacitor);
	place('R2', 450, 50, { 1: 'a', 2: mirror }, '330');
	place('R3', 450, 280, { 1: 'b', 2: 'long' }, '330');
	place('D3', 220, 50, { 1: 'GND', 2: 'a' });
	place('D7', 220, 280, { 1: 'GND', 2: 'b' });
	for (const [net, pads] of endpoints) {
		const line = [];
		pads.sort(([x], [u]) => x - u);
		for (let j = 1; j < pads.length; j++) {
			const [x, y] = pads[j - 1];
			const [u, v] = pads[j];
			if (y === v) {
				line.push(x, y, u, v);
			}
			else {
				const mid = net === 'tx' ? x - 40 : u - 100;
				line.push(x, y, mid, y, mid, y, mid, v, mid, v, u, v);
			}
		}
		if (line.length)
			page.wires.push([line, net]);
	}
	return page;
}
