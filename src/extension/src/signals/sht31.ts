import type { SensorAdapter } from './sensor-adapter.ts';
import { Sht31, bindSht31 } from '../../../core/devices/sht31.ts';
import { sht31Address } from '../../../core/devices/wiring.ts';
import sensor from '../../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };

export { Sht31 } from '../../../core/devices/sht31.ts';

// SHT31-specific wiring, symbol and legacy ABI belong to this device.
// Merely registering a sensor category does not opt another part into them.
export const sht31Adapter: SensorAdapter = {
	profile: sensor.id,
	label: 'SHT31',
	protocol: 'I²C',
	lines: ['SDA', 'SCL'] as const,
	optional: new Set(['ALERT', 'NRESET', 'R', 'EPAD']),
	legacyAsset: 'sht31.wasm',
	address: sht31Address,
	bind(bus, part, wiring, mhz, definition, capture) {
		if (!wiring) throw new Error(part.ref + ' 缺少已核实的 I²C 接线');
		const sensor = new Sht31(definition(part.profile), wiring, mhz);
		return { ...bindSht31(bus, part, sensor, definition, capture), get reads() { return sensor.reads; } };
	},
};
