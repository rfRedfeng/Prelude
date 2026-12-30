import { PinChannel } from '../solver/pin-channel.ts';

export interface I2cTarget {
	begin(read: boolean, now: number): boolean;
	write(byte: number, now: number): boolean;
	read(index: number, now: number): number;
	readByte?(count: number): void;
}

// A 7-bit I²C target with open-drain SDA. Only the master drives SCL.
// Holds SDA through clock high and releases it for the master's read ACK.
export function i2cTarget(sdaNet: string, sclNet: string, address: number, target: I2cTarget) {
	let phase: 'idle' | 'address' | 'receive' | 'send' = 'idle';
	let data: boolean | undefined, clock: boolean | undefined;
	let bits = 0, byte = 0, index = 0;
	let pullLow = false, ack = false, read = false;

	function reset(start: boolean) {
		phase = start ? 'address' : 'idle';
		pullLow = ack = false;
		bits = byte = index = 0;
	}

	function level(volts: number, vdd: number) {
		return volts <= 0.25 * vdd ? false : volts >= 0.75 * vdd ? true : undefined;
	}

	function observe(sdaV: number | null, sclV: number | null, vdd: number, now: number) {
		if (sdaV === null || sclV === null || vdd <= 0) {
			data = clock = undefined;
			reset(false);
			return;
		}
		const sda = level(sdaV, vdd), scl = level(sclV, vdd);
		const prevSda = data, prevScl = clock;
		data = sda;
		if (scl === undefined) return;
		clock = scl;
		if (scl && prevScl && sda !== undefined && prevSda !== undefined && sda !== prevSda) {
			reset(!sda); // START, repeated START or STOP
			return;
		}
		if (phase === 'idle' || prevScl === scl || prevScl === undefined) return;
		if (scl) {
			bits++;
			if (phase === 'send') {
				if (bits === 9) {
					target.readByte?.(++index); // includes the final NACKed byte
					ack = sda === false;
				}
				return;
			}
			if (sda === undefined) {
				reset(false);
				return;
			}
			if (bits > 8) return;
			byte = (byte << 1) | Number(sda);
			if (bits === 8) {
				if (phase === 'address') {
					read = !!(byte & 1);
					ack = byte >> 1 === address && target.begin(read, now);
				}
				else ack = target.write(byte, now);
			}
			return;
		}
		if (bits === 9) {
			if (!ack) {
				reset(false);
				return;
			}
			if (phase === 'address') phase = read ? 'send' : 'receive';
			bits = byte = 0;
		}
		if (phase === 'send') {
			if (bits === 0) byte = target.read(index, now);
			pullLow = bits < 8 && !(byte & (0x80 >> bits));
		}
		else pullLow = bits === 8 && ack;
	}

	return new PinChannel(new Map([[0, sdaNet], [1, sclNet]]), {
		pad: io => ({ high: false, low: io === 0 && pullLow, pullUp: false, pullDown: false }),
		receive: (_levels, volts, vdd, now) => {
			const previous = pullLow;
			observe(volts.get(0) ?? null, volts.get(1) ?? null, vdd, now!);
			return previous !== pullLow;
		},
	});
}
