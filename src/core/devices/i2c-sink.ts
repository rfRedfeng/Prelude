import type { PeripheralComponent } from '../runtime/peripherals.ts';
import { PinChannel } from '../solver/pin-channel.ts';

interface I2cSinkOptions {
	ref: string;
	sda: string;
	scl: string;
	address: number;
	target: { begin(): void; write(byte: number): void };
}

// NXP UM10204 rev. 7.0 §3.1. Write-only, 7-bit target. Only a low
// terminal on the ninth clock confirms a byte, even if we requested ACK.
export function createI2cSink({ ref, sda, scl, address, target }: I2cSinkOptions) {
	if (!Number.isInteger(address) || address < 0 || address > 0x7F)
		throw new Error(`${ref} I²C 地址需要 7 位整数`);

	let writes = 0;
	let transactions = 0;
	let data: boolean | undefined;
	let clock: boolean | undefined;
	let active = false;
	let addressed = false;
	let bits = 0;
	let byte = 0;
	let ack = false;

	function reset(start: boolean) {
		active = start;
		addressed = ack = false;
		bits = byte = 0;
	}

	// Use the same thresholds as the pin solver. A capacitive edge can
	// pass through the transition band without creating extra clock edges.
	function level(v: number, vdd: number) {
		return v <= 0.25 * vdd ? false : v >= 0.75 * vdd ? true : undefined;
	}

	function observe(vData: number | null, vClock: number | null, vdd: number) {
		if (vData === null || vClock === null || !Number.isFinite(vData) || !Number.isFinite(vClock)
			|| !Number.isFinite(vdd) || vdd <= 0) {
			// No pull-up or no supply. Reacquire both lines before START.
			data = clock = undefined;
			reset(false);
			return;
		}

		const prevClock = clock;
		const prevData = data;
		const scl = level(vClock, vdd);
		const sda = level(vData, vdd);
		if (scl === undefined) {
			// Preserve the last definite clock, but do not infer START or STOP
			// from an SDA change that happened while SCL was indeterminate.
			data = undefined;
			return;
		}
		clock = scl;
		if (sda !== undefined)
			data = sda;
		if (scl && prevClock && sda !== undefined && prevData !== undefined && prevData !== sda) {
			reset(!sda); // START (also repeated START) or STOP.
			return;
		}
		if (!active || prevClock === scl)
			return;
		if (!scl) {
			// Assert after bit eight, release after bit nine. Changing the
			// drive requests a second solve at this same SCL-low instant.
			if (bits === 8)
				ack = true;
			if (bits === 9) {
				ack = false;
				bits = byte = 0;
			}
			return;
		}
		if (sda === undefined) {
			data = undefined;
			reset(false);
			return;
		}
		if (++bits <= 8) {
			byte = (byte << 1) | Number(sda);
			if (bits === 8 && !addressed && byte !== (address << 1))
				reset(false); // Ignore other addresses and all reads until START.
			return;
		}
		if (!ack || sda) {
			reset(false);
			return;
		}
		if (!addressed) {
			addressed = true;
			target.begin();
			transactions++;
		}
		else {
			target.write(byte);
			writes++;
		}
	}

	const channel = new PinChannel(new Map([[0, sda], [1, scl]]), {
		pad: io => ({ high: false, low: io === 0 && ack, pullUp: false, pullDown: false }),
		receive: (_levels, volts, vdd) => {
			const previous = ack;
			observe(volts.get(0) ?? null, volts.get(1) ?? null, vdd);
			return previous !== ack;
		},
	});
	return {
		ref,
		channel,
		labels: ['SDA', 'SCL'],
		powerLost() { data = clock = undefined; reset(false); },
		get writes() { return writes; },
		get transactions() { return transactions; },
	} satisfies PeripheralComponent & { readonly writes: number; readonly transactions: number };
}
