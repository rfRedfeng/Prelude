import chip from '../../sensor-sdk/examples/esp32c3.binding.json' with { type: 'json' };

export const c3Module = chip;

// A virtual adapter, never a catalogue footprint. Numbers are internal model
// indices only. Users select actual symbol pins by name and net.
const roles = ['VDD', 'EN', 'GND', 'EP', ...Array.from({ length: 49 }, (_, i) => i)
	.filter(io => io < 22 || io >= 26)
	.map(io => `IO${io}`)];
export const s3Adapter = {
	$schema: chip.$schema,
	version: 1,
	id: 'espressif.s3.virtual.v1',
	category: 'mcu',
	driver: 'espressif.s3.xtensa',
	match: { manufacturer: 'Espressif', mpn: 'ESP32-S3 · 虚拟转接', footprint: 'virtual' },
	bus: { kind: 'pins' },
	inputs: [],
	pins: roles.map((role, index) => ({ role, label: index ? role : '3V3', number: String(index + 1) })),
};

export function gpioTerminals(profile: { pins: { role: string }[] }) {
	return new Map(profile.pins.filter(p => /^IO\d+$/.test(p.role)).map(p => [p.role, Number(p.role.slice(2))]));
}
