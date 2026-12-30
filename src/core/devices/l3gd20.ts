import type { PinModule } from './pin-module.ts';
import { modulePins } from './pin-module.ts';
import { spiLines, spiTarget } from './spi-target.ts';

const id = 'st.l3gd20.spi.v1';
const axes = ['rateX', 'rateY', 'rateZ'];

export const l3gd20: PinModule = {
	definition: {
		id, version: 1, driver: id, category: 'sensor',
		match: { manufacturer: 'STMicroelectronics', mpn: 'L3GD20', footprint: 'virtual' },
		pins: modulePins(['VDD', 'GND', ...spiLines]),
		bus: { kind: 'spi', mode: 3, order: 'msb' },
		inputs: axes.map(name => ({ name, unit: '°/s', min: -2000, max: 2000, initial: 0 })),
	},
	lines: spiLines, protocol: 'SPI',
	create(port, mhz, input) {
		const registers = new Uint8Array(256);
		registers[0x0f] = 0xd4;
		registers[0x20] = 7;
		const ctrl1 = 0x20, ctrl4 = 0x23, status = 0x27, firstAxis = 0x28, lastAxis = 0x2d;
		let next = Infinity, reads = 0, read = false, increment = false, command = true, address = 0, seen = 0;
		const period = () => Math.round(1000000 * mhz / [95, 190, 380, 760][registers[ctrl1] >> 6]);

		function update(now: number) {
			if (now < next) return;
			const range = (registers[ctrl4] >> 4) & 3;
			const sensitivity = [0.00875, 0.0175, 0.07, 0.07][range];
			const limit = [250, 500, 2000, 2000][range];
			const enabled = registers[ctrl1] & 7;
			for (let i = 0; i < 3; i++) {
				if (!(enabled & (1 << i))) continue;
				const dps = Math.max(-limit, Math.min(limit, input(axes[i])));
				const raw = Math.round(dps / sensitivity);
				const bigEndian = (registers[ctrl4] & 64) !== 0;
				registers[firstAxis + 2 * i + Number(bigEndian)] = raw & 255;
				registers[firstAxis + 2 * i + Number(!bigEndian)] = (raw >> 8) & 255;
			}
			registers[status] = (registers[status] & 15 ? 0x80 : 0) | 8 | enabled;
			const interval = period();
			next += (Math.floor((now - next) / interval) + 1) * interval;
		}

		function write(reg: number, byte: number, now: number) {
			if (reg < 0x20 || reg > 0x24) return;
			registers[reg] = byte;
			if (reg === ctrl1) {
				next = (byte & 8) && (byte & 7) ? now + period() : Infinity;
				registers[status] = 0;
			}
		}

		let buffered: Uint8Array | undefined;
		const channel = spiTarget(port, {
			select() {
				command = true;
				seen = 0;
				buffered = undefined;
			},
			exchange(byte, now) {
				update(now);
				if (command) {
					command = false;
					read = !!(byte & 0x80);
					increment = !!(byte & 0x40);
					address = byte & 63;
					if (read && (registers[ctrl4] & 0x80)) buffered = registers.slice(firstAxis, lastAxis + 1);
				}
				else {
					if (!read) write(address, byte, now);
					else if (address >= firstAxis && address <= lastAxis) {
						seen |= 1 << (address - firstAxis);
						if (seen === 63) {
							reads++;
							seen = 0;
							registers[status] = 0;
						}
					}
					if (increment) address = (address + 1) & 63;
				}
				if (!read) return;
				return buffered?.[address - firstAxis] ?? registers[address];
			},
			deselect() {},
		});
		return {
			channel,
			get supplyUa() {
				if (!(registers[ctrl1] & 8)) return 5;
				return registers[ctrl1] & 7 ? 6100 : 2000;
			},
			get next() { return next; },
			get reads() { return reads; },
			observe(now) { update(now); return false; },
		};
	},
};
