import type { I2cSensor } from './i2c-sensors.ts';
import { sensorModule } from './i2c-sensors.ts';

const definition = sensorModule('bosch.bmp280.i2c.v1', 'Bosch Sensortec', 'BMP280',
	0x76, ['VDD', 'GND', 'SCL', 'SDA', 'SDO', 'CSB'], [
		{ name: 'pressure', unit: 'hPa', min: 300, max: 1100, initial: 1013.25 },
		{ name: 'temperature', unit: '°C', min: -40, max: 85, initial: 25 },
	]);

// A fixed, synthetic set of little-endian trim coefficients. Bosch's
// compensation equations reduce to linear functions with these coefficients.
const calibration = new Uint8Array(24);
const trim = new DataView(calibration.buffer);
trim.setUint16(0, 16384, true); // dig_T1
trim.setInt16(2, 16384, true);  // dig_T2
trim.setUint16(6, 32768, true); // dig_P1
const standbyUs = [500, 62500, 125000, 250000, 500000, 1000000, 2000000, 4000000];
const oversampling = [0, 1, 2, 4, 8, 16, 16, 16];
const skipped = 0x80000;

export const bmp280: I2cSensor = {
	definition,
	address(port, high, low) {
		if (port('VDD') !== high || port('GND') !== low || port('CSB') !== high || ![high, low].includes(port('SDO')))
			throw new Error('BMP280 I²C 需要 VDD、CSB 接 3V3，GND 接地，SDO 接 GND 或 3V3');
		return port('SDO') === high ? 0x77 : 0x76;
	},
	create(mhz, input) {
		let next = Infinity, measuring = false, reads = 0;
		let ctrl = 0, config = 0, pressure = skipped, temperature = skipped;
		let pointer = 0, byteRegister = 0, readStart = 0, expectingRegister = true;
		let snapshot: number[] = [];
		const mode = () => ctrl & 3;
		const osT = () => oversampling[(ctrl >> 5) & 7];
		const osP = () => oversampling[(ctrl >> 2) & 7];
		const duration = () => Math.round(mhz * (1250 + 2300 * osT() + (osP() ? 2300 * osP() + 575 : 0)));

		function update(now: number) {
			while (now >= next) {
				if (!measuring) {
					measuring = true;
					next += duration();
					continue;
				}
				if (osT()) temperature = Math.round(262144 + input('temperature') * 5120);
				if (osP()) pressure = Math.round(1048576 - input('pressure') * 100 * 32768 / 6250);
				measuring = false;
				if (mode() === 3) next += Math.round(mhz * standbyUs[config >> 5]);
				else {
					ctrl &= ~3;
					next = Infinity;
				}
			}
		}

		function readRegister(reg: number) {
			if (reg >= 0x88 && reg < 0x88 + calibration.length) return calibration[reg - 0x88];
			if (reg >= 0xf7 && reg <= 0xfc) return snapshot[reg - 0xf7];
			if (reg === 0xd0) return 0x58;
			if (reg === 0xf3) return measuring ? 8 : 0;
			if (reg === 0xf4) return ctrl;
			if (reg === 0xf5) return config;
			return 0;
		}

		function packed(raw: number) { return [raw >> 12, (raw >> 4) & 255, (raw & 15) << 4]; }

		return {
			get supplyUa() {
				// Pressure uses the typical peak as an envelope for the
				// combined conversion. Do not add both peak currents.
				if (measuring && osP()) return 720;
				if (measuring && osT()) return 325;
				return mode() === 3 ? 0.2 : 0.1;
			},
			get next() { return next; },
			get reads() { return reads; },
			update,
			begin(read, now) {
				update(now);
				if (read) {
					readStart = pointer;
					snapshot = [...packed(pressure), ...packed(temperature)];
				}
				else expectingRegister = true;
				return true;
			},
			write(byte, now) {
				if (expectingRegister) {
					pointer = byteRegister = byte;
				}
				else if (byteRegister === 0xf4) {
					ctrl = byte;
					measuring = !!mode();
					next = measuring ? now + duration() : Infinity;
				}
				else if (byteRegister === 0xf5 && !mode()) config = byte & 0xfc;
				else if (byteRegister === 0xe0 && byte === 0xb6) {
					ctrl = config = 0;
					pressure = temperature = skipped;
					measuring = false;
					next = Infinity;
				}
				expectingRegister = !expectingRegister; // alternating register and value bytes
				return true;
			},
			read(index, now) {
				update(now);
				return readRegister((readStart + index) & 255);
			},
			readByte(count) {
				pointer = (readStart + count) & 255;
				if (readStart === 0xf7 && count === 6) reads++;
			},
		};
	},
};
