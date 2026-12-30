import type { I2cSensor } from './i2c-sensors.ts';
import { sensorModule } from './i2c-sensors.ts';

const definition = sensorModule('rohm.bh1750.i2c.v1', 'ROHM', 'BH1750',
	0x23, ['VDD', 'GND', 'SCL', 'SDA', 'ADDR'],
	[{ name: 'illuminance', unit: 'lx', min: 0, max: 100000, initial: 300 }]);

export const bh1750: I2cSensor = {
	definition,
	address(port, high, low) {
		if (port('VDD') !== high || port('GND') !== low || ![high, low].includes(port('ADDR')))
			throw new Error('BH1750 需要 3V3、GND，ADDR 需接 GND 或 3V3');
		return port('ADDR') === high ? 0x5c : 0x23;
	},
	create(mhz, input) {
		let next = Infinity, interval = 0, scale = 1, continuous = false;
		let powered = false, mtreg = 69, value = 0, snapshot = 0, reads = 0, written = false;

		function update(now: number) {
			if (now < next) return;
			value = Math.min(65535, Math.round(input('illuminance') * scale));
			next = continuous ? next + (1 + Math.floor((now - next) / interval)) * interval : Infinity;
			if (!continuous) powered = false;
		}

		return {
			get supplyUa() { return powered ? 120 : 0.01; },
			get next() { return next; },
			get reads() { return reads; },
			update,
			begin(read, now) {
				update(now);
				if (read) snapshot = value;
				else written = false;
				return true;
			},
			write(byte, now) {
				if (written) return false;
				written = true;
				if (byte === 0x00) {
					powered = false;
					next = Infinity;
				}
				else if (byte === 0x01) powered = true;
				else if (byte === 0x07) {
					if (powered) value = 0;
				}
				else if ((byte & 0xf8) === 0x40) mtreg = (mtreg & 31) | ((byte & 7) << 5);
				else if ((byte & 0xe0) === 0x60) mtreg = (mtreg & 224) | (byte & 31);
				else {
					const mode = byte & 0x0f;
					const repeat = (byte & 0xf0) === 0x10;
					if ((!repeat && (byte & 0xf0) !== 0x20) || ![0, 1, 3].includes(mode) || mtreg < 31 || mtreg > 254)
						return false;
					powered = true;
					continuous = repeat;
					// ROHM typical conversion times and sensitivity ratios.
					interval = Math.round((mode === 3 ? 16000 : 120000) * mhz * mtreg / 69);
					scale = 1.2 * mtreg / 69 * (mode === 1 ? 2 : 1);
					next = now + interval;
				}
				return true;
			},
			read(index) { return index === 0 ? snapshot >> 8 : index === 1 ? snapshot & 255 : 0xff; },
			readByte(count) { if (count === 2) reads++; },
		};
	},
};
