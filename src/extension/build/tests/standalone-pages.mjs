import { readFileSync } from 'node:fs';
import { pin } from './fixture.mjs';

// Use the fixed, synthetic lamp sheet here. COSIM_PAGE may point at a
// different user drawing whose pin positions need not match this fixture.
function sheet(keep) {
	const page = JSON.parse(readFileSync(new URL('../../../examples/baseline/plugin/lamps.json', import.meta.url))).value;
	page.parts = page.parts.filter(p => keep.includes(p.pos[0]));
	page.components = Object.fromEntries(page.parts.map(p => [p.uid, page.components[p.uid]]));
	for (const n of [4, 5, 6, 15, 17])
		pin(page, 'U9', n).net = '';
	page.wires = page.wires.slice(0, 4); // 3V3, EN, GND and EP.
	return page;
}

export function powerOnlyPage() {
	const page = sheet(['U9']);
	pin(page, 'U9', 3).net = '';
	pin(page, 'U9', 18).net = '';
	return page;
}

export function dividerPage() {
	const page = sheet(['U9', 'R1', 'R2']);
	pin(page, 'U9', 3).net = '';
	pin(page, 'U9', 18).net = '';
	pin(page, 'U9', 7).net = 'MID';
	pin(page, 'R1', 1).net = '3V3';
	pin(page, 'R2', 1).net = 'GND';
	pin(page, 'R1', 2).net = 'MID';
	pin(page, 'R2', 2).net = 'MID';
	page.wires.push(
		[[270, 100, 270, 90], '3V3'],
		[[270, 160, 270, 150], 'GND'],
		[[0, 200, 230, 200, 230, 200, 230, 160, 230, 160, 230, 100], 'MID'],
	);
	return page;
}

export function sharedOutputPage(loaded) {
	const page = sheet(loaded ? ['U9', 'SW1', 'R5', 'R6', 'R7', 'R1', 'R2', 'R3', 'LED1', 'R4', 'LED4'] : ['U9']);
	pin(page, 'U9', 7).net = 'OUT1'; // IO8 input shares IO4's output.
	const shared = [150, 100, 0, 100, 0, 100, 0, 200];
	page.wires.push([shared, 'OUT1']);
	if (!loaded) {
		pin(page, 'U9', 18).net = '';
		return page;
	}

	// OUT1 has a direct pull-up in parallel with 3V3 → R3 → R2 → LED1.
	// R2 is reversed. LED4 is powered independently. SW1 drives IO0.
	// Bias IO1 high and IO3 low to keep the stock firmware in single-output mode.
	pin(page, 'U9', 17).net = 'KEY2';
	pin(page, 'U9', 15).net = 'KEY3';
	pin(page, 'R1', 1).net = '3V3';
	pin(page, 'R2', 2).net = 'MID';
	pin(page, 'R3', 2).net = 'MID';
	pin(page, 'R3', 1).net = '3V3';
	pin(page, 'LED1', 1).net = 'OUT1';
	pin(page, 'LED1', 2).net = 'ANODE2';
	pin(page, 'R4', 2).net = '3V3';
	shared.push(150, 100, 230, 100, 150, 100, 150, 70, 150, 70, 370, 70, 370, 70, 370, 100);
	page.wires.push(
		[[270, 100, 270, 90], '3V3'],
		[[330, 100, 330, 160, 330, 160, 270, 160], 'ANODE2'],
		[[230, 160, 230, 220], 'MID'],
		[[270, 220, 270, 210], '3V3'],
		[[230, 280, 230, 270], '3V3'],
		[[270, 280, 330, 280], 'ANODE4'],
		[[370, 280, 370, 270], 'GND'],
		[[370, 360, 410, 360], '3V3'],
		[[250, 370, 250, 360], 'GND'],
		[[150, 340, 250, 340, 250, 340, 330, 340], 'KEY1'],
		[[250, 430, 250, 440], '3V3'],
		[[150, 400, 250, 400], 'KEY2'],
		[[250, 490, 250, 480], 'GND'],
		[[150, 460, 250, 460], 'KEY3'],
	);
	return page;
}
