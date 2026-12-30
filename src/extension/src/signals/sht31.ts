import { bindSht31 } from '../../../core/devices/sht31.ts';
import { sensorWiring } from '../../../core/devices/wiring.ts';
import sensor from '../../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };

export { Sht31 } from '../../../core/devices/sht31.ts';

// SHT31-specific wiring, symbol and legacy ABI belong to this device.
// Merely registering a sensor category does not opt another part into them.
export const sht31Adapter = {
	profile: sensor.id,
	label: 'SHT31',
	protocol: 'I²C',
	lines: ['SDA', 'SCL'] as const,
	optional: new Set(['ALERT', 'NRESET', 'R', 'EPAD']),
	legacyAsset: 'sht31.wasm',
	resolve: sensorWiring,
	bind: bindSht31,
};
