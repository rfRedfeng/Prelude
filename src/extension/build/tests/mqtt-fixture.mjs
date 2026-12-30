import { compileBindings } from '../../src/bindings.ts';
import { labC3, labMqtt, labSht } from '../../src/lab-parts.ts';
import { definition } from '../../src/registry.ts';

// Same C3, SHT31 and lamp positions as the classroom recipe. Only the
// firmware in this example chooses GPIO4 as TX and GPIO3 as RX.
export function mqttSource() {
	const symbols = [];
	const components = {};
	const wires = [];
	function place(ref, spec, x, y, nets, value, padOffsets) {
		const profile = definition(spec.model);
		const pins = profile.pins.map(({ number }, i) => {
			const [dx, dy] = padOffsets?.[i] ?? [spec.pins[i].x, spec.pins[i].y];
			return { number, x: x + dx, y: y + dy };
		});
		symbols.push({ uid: ref, id: `source-${ref}`, ref, x, y, rotation: 0, mirror: false, pins });
		components[ref] = {
			props: { 'Designator': ref, 'Manufacturer Part': profile.match.mpn, 'Device': spec.deviceId, 'Symbol': spec.symbolId, 'Value': value ?? spec.name },
			pinInfoMap: Object.fromEntries(profile.pins.map(({ number, label }) => [number, { number, name: label, net: nets[number] ?? '' }])),
		};
	}
	place('U1', labC3, 390, 430, { 1: '3V3', 2: '3V3', 3: 'MCU_TX', 4: 'SDA', 5: 'SCL', 6: 'LED_OUT', 9: 'GND', 15: 'MCU_RX', 19: 'GND' });
	place('TH1', labSht, 800, 455, { 1: 'SDA', 2: 'GND', 4: 'SCL', 5: '3V3', 8: 'GND' });
	place('MQ1', labMqtt, 670, 225, { 1: '3V3', 2: 'GND', 3: 'MCU_TX', 4: 'MCU_RX' });
	const resistor = { model: 'generic.resistor' };
	place('R1', resistor, 550, 560, { 1: 'SDA', 2: '3V3' }, '10k', [[0, -20], [0, 20]]);
	place('R2', resistor, 640, 560, { 1: 'SCL', 2: '3V3' }, '10k', [[0, -20], [0, 20]]);
	place('R3', resistor, 590, 350, { 1: 'LED_OUT', 2: 'LED_A' }, '330', [[-20, 0], [20, 0]]);
	place('LED1', { model: 'xinglight.green' }, 715, 350, { 1: 'GND', 2: 'LED_A' }, 'LED', [[20, 0], [-20, 0]]);
	function connect(net, ...line) {
		wires.push({ net, line });
	}
	connect('3V3', 260, 510, 315, 510);
	connect('3V3', 260, 490, 315, 490);
	connect('GND', 315, 350, 240, 350);
	connect('GND', 315, 330, 285, 330);
	connect('3V3', 870, 490, 940, 490);
	connect('GND', 730, 430, 685, 430);
	connect('GND', 870, 430, 935, 430);
	connect('LED_OUT', 465, 350, 570, 350);
	connect('LED_A', 610, 350, 695, 350);
	connect('GND', 735, 350, 800, 350);
	connect('3V3', 550, 580, 550, 635);
	connect('3V3', 640, 580, 640, 635);
	connect('SDA', 465, 490, 550, 490, 550, 490, 730, 490, 550, 540, 550, 490);
	connect('SCL', 465, 450, 640, 450, 640, 450, 730, 450, 640, 540, 640, 450);
	connect('3V3', 740, 230, 805, 230);
	connect('GND', 740, 210, 805, 210);
	connect('MCU_TX', 465, 510, 495, 510, 495, 510, 495, 230, 495, 230, 600, 230);
	connect('MCU_RX', 315, 410, 180, 410, 180, 410, 180, 210, 180, 210, 600, 210);
	return { symbols, components, wires };
}

export function mqttThermal() {
	const board = compileBindings(mqttSource(), { MQ1: { profile: labMqtt.model, pins: { 1: '1', 2: '2', 3: '3', 4: '4' } } });
	board.pinSimulation = true;
	return board;
}
