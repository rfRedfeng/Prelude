import type { RuntimeCircuit, RuntimePart as Part } from '../../../core/circuit/types.ts';
import type { Definition } from '../../../core/contracts/index.ts';
import type { Environment, Input } from '../../../core/devices/environment.ts';
import type { I2cSensor } from '../../../core/devices/i2c-sensors.ts';
import type { PinModule } from '../../../core/devices/pin-module.ts';
import { checkPinModule, mountPinModule } from '../../../core/devices/pin-module.ts';
import type { Wiring } from '../../../core/devices/wiring.ts';
import type { Peripherals } from '../../../core/runtime/peripherals.ts';
import type { PinChannel } from '../../../core/solver/pin-channel.ts';
import type { Capture } from './capture.ts';
import { bindI2cSensor } from '../../../core/devices/i2c-sensors.ts';

type Lookup = (id: string) => Definition;

export interface SensorAdapter {
	profile: string;
	label: string;
	protocol: string;
	lines: readonly string[];
	optional: ReadonlySet<string>;
	legacyAsset?: string;
	address?(part: Part, port: (role: string) => string, high: string, low: string, definition: Lookup): number;
	check?(board: RuntimeCircuit, part: Part, root: (net: string) => string, high: string, low: string, definition: Lookup): string[];
	bind(bus: Peripherals, part: Part, wiring: Wiring | undefined, mhz: number, definition: Lookup, capture?: Capture): {
		channel: PinChannel;
		wiring?: Wiring;
		inputs: Input[];
		environment: Environment;
		readonly reads: number;
	};
}

export function i2cSensorAdapter(sensor: I2cSensor): SensorAdapter {
	const { id, match } = sensor.definition;
	return {
		profile: id, label: match.mpn, protocol: 'I²C', lines: ['SDA', 'SCL'], optional: new Set(),
		address: (part, port, high, low) => {
			try { return sensor.address(port, high, low); }
			catch (error) { throw new Error(part.ref + ' · ' + (error instanceof Error ? error.message : String(error))); }
		},
		bind(bus, part, wiring, mhz, definition, capture) {
			if (!wiring) throw new Error(part.ref + ' 缺少已核实的 I²C 接线');
			return bindI2cSensor(bus, part, wiring, mhz, sensor, definition, capture);
		},
	};
}

export function pinSensorAdapter(module: PinModule): SensorAdapter {
	return {
		profile: module.definition.id, label: module.definition.match.mpn, protocol: module.protocol,
		lines: module.lines, optional: new Set(),
		check: (board, part, root, high, low, def) => checkPinModule(module, board, part, root, high, low, def),
		bind: (bus, part, _wiring, mhz, definition) => mountPinModule(bus, part, module, mhz, definition),
	};
}
