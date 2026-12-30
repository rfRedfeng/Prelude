import { convert } from '../../extension/src/board.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { targets } from '../../extension/src/firmware.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { device } from './target.ts';

// Synthetic EDA netlist. Physical package numbers are intentionally independent of the adapter.
export function schematic(program, { remap, series, cap, addr = 'GND', sda = 'SDA', scl = 'SCL', load = '330', key = 'KEY', supply = '3V3' } = {}) {
	const symbols = [];
	const components = {};
	function add(uid, mpn, nets, names = [], Value) {
		const x = 100 * symbols.length;
		const entries = nets.map((net, i) => ({ number: String(i + 1), name: names[i] ?? String(i + 1), net }));
		symbols.push({ uid, id: 'symbol-' + uid, ref: uid, x, y: 0, rotation: 0, mirror: false,
			pins: entries.map(({ number }, i) => ({ number, x, y: i * 10 })) });
		components[uid] = { props: { Designator: uid, 'Manufacturer Part': mpn, Value },
			pinInfoMap: Object.fromEntries(entries.map(p => [p.number, p])) };
	}
	const pins = Array(48).fill('');
	for (const n of [1, 7, 9, 24, 36, 48]) pins[n - 1] = '3V3';
	for (const n of [8, 23, 35, 44, 47]) pins[n - 1] = 'GND';
	pins[23] = supply;
	pins[14] = 'LIGHT';
	if (program === 'button') {
		pins[9] = 'KEY';
		add('SW1', 'TSA016A2518A', ['3V3', '', key, '']);
		add('R2', '', ['KEY', 'GND'], [], '10k');
	}
	else {
		pins[remap ? 44 : 41] = 'SCL';
		pins[remap ? 45 : 42] = 'SDA';
		add('R2', '', ['SDA', '3V3'], [], '10k');
		add('R3', '', ['SCL', '3V3'], [], '10k');
		if (series) {
			add('R4', '', ['SDA', 'JUMPER'], [], '0R');
			add('SW2', 'TSA016A2518A', ['JUMPER', '', 'REMOTE', '']);
			add('R5', '', ['REMOTE', '3V3'], [], '10k');
		}
		if (cap) add('C1', 'MLCC', ['SDA', 'GND'], [], cap);
		if (program !== 'hal-wire') add('U2', 'SHT31-DIS-B2.5kS', [series ? 'REMOTE' : sda, addr, '', scl, '3V3', '', '', 'GND', ''],
			['SDA', 'ADDR', 'ALERT', 'SCL', 'VDD', 'NRESET', 'R', 'VSS', 'EPAD']);
	}
	add('U1', 'STM32F103C8T6', pins, device.pins.map(p => p.label));
	add('R1', '', ['LIGHT', 'ANODE'], [], load);
	add('D1', 'XL-1005UGC', ['GND', 'ANODE'], ['K', 'A']);
	const board = convert(symbols, components, []);
	board.pinSimulation = true;
	return board;
}

export async function startWith(asset, program, options, engines, pinDevices) {
	const board = schematic(program, options);
	const file = program + '.bin';
	const image = targets.bind(board.mcu, file, await asset(file));
	return createTimedRuntime({ board, image, asset, engines, pinDevices, inputs: new Map(), electrical: defaults() });
}

export function advance(sim, us) {
	const end = sim.cpu.cycles() + us * sim.cpu.cycles_per_us();
	while (sim.cpu.cycles() < end) {
		const before = sim.cpu.cycles();
		sim.engine.runInterval(sim, (end - before) / (sim.cpu.cycles_per_us() * sim.engine.stepUs), false);
		if (sim.cpu.cycles() <= before) throw Error('仿真未推进');
	}
	return sim.state.currents.get('D1');
}
