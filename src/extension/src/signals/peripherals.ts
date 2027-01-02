import type { Board, Part } from '../board.ts';
import type { MqttTransport } from '../mqtt/transport.ts';
import type { Wiring } from '../sensor.ts';
import type { Capture } from './capture.ts';
import type { MqttBinding } from './mqtt-device.ts';
import { storageModule } from '../../../core/devices/catalogue.ts';
import { mountPinModule } from '../../../core/devices/pin-module.ts';
import { generatorProfile, mountGenerator } from '../../../core/devices/signal-generator.ts';
import { mountDisplay } from '../../../core/devices/displays.ts';
import { legacyEnvironment } from '../../../kernel/sdk.ts';
import { Peripherals as PeripheralBus } from '../../../core/runtime/peripherals.ts';
import { comProfile, definition, mqttProfile, sensorAdapter } from '../registry.ts';
import { ComDevice } from './com-device.ts';
import { MqttDevice } from './mqtt-device.ts';

// Preserve the legacy capture accessors for the plugin's report.
function bind(bus: PeripheralBus, part: Part, wiring: Wiring | undefined, mhz: number, capture?: Capture) {
	const adapter = sensorAdapter(part.profile);
	const sensor = adapter.bind(bus, part, wiring, mhz, definition, capture);
	return {
		...sensor,
		capture,
		get reads() { return sensor.reads; },
		get bus() { return capture?.bus ?? []; },
		get frames() { return capture?.frames ?? []; },
		get edges() { return capture?.window().edges ?? []; },
		get edgeCount() { return capture?.edgeCount ?? 0; },
		get transactions() { return capture?.transactions ?? 0; },
	};
}

export class Peripherals extends PeripheralBus {
	readonly storage = new Map<string, ReturnType<typeof mountPinModule>>();
	readonly displays = new Map<string, ReturnType<typeof mountDisplay>['display']>();
	readonly generators = new Map<string, ReturnType<typeof mountGenerator>>();
	readonly terminals = new Map<string, ComDevice>();
	readonly connectors = new Map<string, MqttDevice>();
	readonly sensors = new Map<string, ReturnType<typeof bind>>();

	constructor(board: Board, wiring: Wiring | ReadonlyMap<string, Wiring> | undefined, mhz: number, diagnostics?: Capture) {
		super();
		for (const part of board.parts) {
			if (part.model === 'display')
				this.displays.set(part.uid, mountDisplay(this, part, legacyEnvironment).display);
			const storage = storageModule(part.profile);
			if (storage)
				this.storage.set(part.uid, mountPinModule(this, part, storage, mhz, definition));
			if (part.profile === generatorProfile)
				this.generators.set(part.uid, mountGenerator(this, part, mhz));
		}
		for (const part of board.sensors) {
			const config = wiring && ('pins' in wiring ? board.sensors.length === 1 ? wiring : undefined : wiring.get(part.uid));
			const sensor = bind(this, part, config, mhz, board.sensors.length === 1 ? diagnostics : undefined);
			this.sensors.set(part.uid, sensor);
		}
	}

	startConnectors(board: Board, mhz: number, settings?: ReadonlyMap<string, MqttBinding>, transport?: (binding?: MqttBinding) => MqttTransport, baud?: ReadonlyMap<string, number>) {
		for (const part of board.parts) {
			if (part.profile === mqttProfile) {
				const binding = settings?.get(part.uid);
				const device = new MqttDevice(part, mhz, binding, transport?.(binding));
				this.connectors.set(part.uid, device);
				this.install(part.uid, device);
			}
			if (part.profile === comProfile) {
				const device = new ComDevice(part, mhz, baud?.get(part.uid));
				this.terminals.set(part.uid, device);
				this.install(part.uid, device);
			}
		}
	}

	override stop() {
		try { super.stop(); }
		finally {
			this.displays.clear();
			this.generators.clear();
			this.storage.clear();
			this.terminals.clear();
			this.connectors.clear();
			// Keep the last sensor inputs readable for the session report.
		}
	}
}
