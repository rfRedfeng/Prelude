// Reuse the saved-page parser. Keep the placement geometry and editable values,
// never source-project UUIDs, device paths, solved nets or firmware bindings.
import { examplePage } from '../build/tests/example-page.mjs';

const directories = { pwm: '02-PWM-Instruments', displays: '03-LCD-OLED', buses: '04-Bus-Display' };
const system = new Map([['Ground', 'G'], ['Rail', 'V'], ['LED', 'LED'], ['SPST', 'SW'], ['Resistor', 'R']]);

export async function exampleLayouts() {
	const layouts = {};
	for (const [id, directory] of Object.entries(directories)) {
		const { parts, wires } = await examplePage(directory);
		const elements = parts.map(({ Designator: ref, OtherProperty: props, X, Y, Rotation, pins }) => {
			const model = props['Prelude Device'] || props['Prelude Instrument'] || system.get(props['Sim Model Title']);
			if (!model || !pins.length)
				throw new Error(directory + ' 不支持的器件 ' + ref);
			const value = model === 'V' ? props['Voltage[V]'] : model === 'R' ? props.Value : undefined;
			return {
				ref, model, x: X, y: Y, rotation: Rotation, value,
				pins: pins.map(p => ({ number: p.PinNumber, x: p.X, y: p.Y })),
			};
		});
		const routes = wires.map(w => ({
			net: w.getState_Net(),
			line: w.getState_Line(),
		}));
		// In the saved PWM drawing two rails touch the resistor pins directly.
		// Give each contact a short wire so create() never receives a dot.
		for (const { line } of routes) {
			if (!line.length)
				throw new Error(directory + ' 缺少导线端点');
			for (const span of line) {
				const [x, y, a, b] = span;
				if (x !== a || y !== b) continue;
				const touching = elements.filter(p => p.pins.some(pin => pin.x === x && pin.y === y));
				const rail = touching.find(p => p.model === 'V' && p.rotation === 0);
				if (!rail || touching.length !== 2 || !touching.some(p => p.model === 'R') || line.length !== 1)
					throw new Error(directory + ' 无法展开重叠端子');
				rail.x -= 10;
				rail.pins[0].x -= 10;
				span[0] -= 10;
			}
		}
		layouts[id] = { elements, routes };
	}
	return layouts;
}
