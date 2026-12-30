import type { Part } from '../board.ts';
import { SerialDevice as SerialEndpoint } from '../../../core/devices/serial-device.ts';
import { serialPins } from '../registry.ts';

export { baudRates } from '../../../core/devices/serial-device.ts';

// Only a live host expires queued replies while simulation is paused.
export abstract class SerialDevice extends SerialEndpoint {
	constructor(part: Part, mhz: number, baud: number) {
		super(serialPins(part), mhz, baud, Date.now);
	}
}
