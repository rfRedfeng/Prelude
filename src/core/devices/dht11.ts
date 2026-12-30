import type { PinModule } from './pin-module.ts';
import { PinChannel } from '../solver/pin-channel.ts';
import { modulePins } from './pin-module.ts';

const id = 'aosong.dht11.single-wire.v1';

export const dht11: PinModule = {
	definition: {
		id, version: 1, driver: id, category: 'sensor',
		match: { manufacturer: 'Aosong', mpn: 'DHT11', footprint: 'virtual' },
		pins: modulePins(['VDD', 'DATA', 'GND']),
		bus: { kind: 'single-wire', profile: 'dht11', lowUs: 50, highUs: 70 },
		inputs: [
			{ name: 'temperature', unit: '°C', min: 0, max: 50, initial: 25 },
			{ name: 'humidity', unit: '%RH', min: 20, max: 90, initial: 55 },
		],
	},
	lines: ['DATA'], protocol: 'DHT 单线', pullUp: 'DATA',
	create(port, mhz, input) {
		let lowSince: number | undefined;
		let allowedAt = Math.round(1000000 * mhz), next = Infinity, reads = 0;
		let pulses: number[] = [];
		let pullLow = false;
		const ticks = (us: number) => Math.round(us * mhz);

		const channel = new PinChannel(new Map([[0, port('DATA')]]), {
			pad: () => ({ high: false, low: pullLow, pullUp: false, pullDown: false }),
			receive: (_levels, volts, vdd, now) => {
				if (next !== Infinity || now === undefined || now < allowedAt) return;
				const v = volts.get(0);
				if (v == null) {
					lowSince = undefined;
					return;
				}
				if (v <= 0.25 * vdd) lowSince ??= now;
				if (v < 0.75 * vdd || lowSince === undefined) return;
				const qualified = now - lowSince >= ticks(18000);
				lowSince = undefined;
				if (!qualified) return;
				const humidity = Math.round(input('humidity')), temperature = Math.round(input('temperature'));
				const frame = [humidity, 0, temperature, 0, (humidity + temperature) & 255];
				pulses = [80, 80];
				for (const byte of frame) {
					for (let bit = 7; bit >= 0; bit--)
						pulses.push(50, byte & (1 << bit) ? 70 : 27);
				}
				pulses.push(50);
				next = now + ticks(30);
				allowedAt = now + ticks(2000000);
			},
		});
		return {
			channel,
			get reads() { return reads; },
			// Standby baseline only. Sending the previous sample on DATA
			// does not identify the sensor's internal conversion interval.
			supplyUa: 60,
			get next() { return next; },
			observe(now) {
				const before = pullLow;
				while (now >= next) {
					const duration = pulses.shift();
					pullLow = duration !== undefined && !pullLow;
					if (duration === undefined) {
						next = Infinity;
						reads++;
					}
					else next += ticks(duration);
				}
				return pullLow !== before;
			},
		};
	},
};
