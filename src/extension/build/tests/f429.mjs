// Synthetic symbol using the source library handle, without a fabricated LCSC number.
import { device as original, target as originalTarget } from '../../../kernel/stm32f4/target.ts';
import { fixture } from './fixture.mjs';

export function f429Lamp(device = original, target = originalTarget, a = 'PB0', b = 'PB1') {
	const page = fixture();
	page.parts = page.parts.filter(p => ['U9', 'R1', 'D7', 'R2', 'D3'].includes(p.pos[0]));
	page.components = Object.fromEntries(page.parts.map(p => [p.uid, page.components[p.uid]]));
	for (const { uid } of page.parts)
		Object.assign(page.components[uid].props, { Device: 'device-' + uid, Symbol: 'symbol-' + uid });
	const [chip, r0, d0, r1, d1] = page.parts;
	const mcu = page.components[chip.uid];
	mcu.props['Manufacturer Part'] = device.match.mpn;
	mcu.props.FootprintName = device.match.footprint;
	mcu.pinInfoMap = {};
	page.wires = [];
	// Both 510 Ω branches in this fixture light on a low output.
	for (const [led, resistor, cathode, anode, y] of [[d0, r0, 'A', 'L1', 220], [d1, r1, 'B', 'L2', 320]]) {
		page.wires.push([[150, y, 230, y], cathode], [[270, y, 330, y], anode], [[370, y, 370, y + 10], '3V3']);
		led.pos = [led.pos[0], 250, y, [['1', 'K', 230, y], ['2', 'A', 270, y]]];
		resistor.pos = [resistor.pos[0], 350, y, [['1', '1', 330, y], ['2', '2', 370, y]]];
		page.components[led.uid].pinInfoMap[1].net = cathode;
		page.components[resistor.uid].pinInfoMap[2].net = '3V3';
		page.components[resistor.uid].props.Value = '510Ω';
		page.components[resistor.uid].props['Manufacturer Part'] = 'generic.resistor';
	}
	chip.pos = ['U9', 100, 160, device.pins.map(({ number, label: name, role }) => {
		const n = Number(number);
		const net = target.power.includes(n) ? '3V3' : target.ground.includes(n) ? 'GND' : role === a ? 'A' : role === b ? 'B' : '';
		mcu.pinInfoMap[number] = { number, name, net };
		const x = net === 'A' || net === 'B' ? 150 : 20 * n;
		const y = net === 'A' ? 220 : net === 'B' ? 320 : 50;
		if (net === '3V3' || net === 'GND')
			page.wires.push([[x, y, x, y - 10], net]);
		return [number, name, x, y];
	})];
	return page;
}
