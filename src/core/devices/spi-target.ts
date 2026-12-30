import { PinChannel } from '../solver/pin-channel.ts';

export const spiLines = ['SCK', 'MOSI', 'MISO', 'CS'] as const;

export interface SpiDevice {
	select(now: number): void;
	exchange(byte: number, now: number): number | undefined;
	deselect(now: number, aligned: boolean): void;
}

// SPI mode 0 or 3, MSB first. Sample rising SCK and change MISO on falling SCK.
// A missing response or inactive CS leaves MISO electrically disconnected.
export function spiTarget(port: (role: string) => string, target: SpiDevice) {
	let selected = false, armed = false, clock: boolean | undefined;
	let bit = 0, input = 0, output: number | undefined, drive: boolean | undefined;

	function signal(v: number | null | undefined, vdd: number) {
		return v == null ? undefined : v <= 0.25 * vdd ? false : v >= 0.75 * vdd ? true : undefined;
	}

	return new PinChannel(new Map(spiLines.map((role, i) => [i, port(role)])), {
		pad: io => ({ high: io === 2 && drive === true, low: io === 2 && drive === false, pullUp: false, pullDown: false }),
		receive: (_levels, volts, vdd, now) => {
			const previous = drive, sck = signal(volts.get(0), vdd);
			const cs = signal(volts.get(3), vdd), din = signal(volts.get(1), vdd);
			if (cs !== false) {
				if (selected) target.deselect(now!, cs === true && bit === 0);
				selected = false;
				armed = cs === true;
				drive = undefined;
			}
			else if (!selected && armed) {
				armed = false;
				selected = true;
				bit = input = 0;
				output = drive = undefined;
				target.select(now!);
			}
			else if (selected && sck !== undefined && clock !== undefined && sck !== clock) {
				if (!sck) drive = output === undefined ? undefined : !!(output & (0x80 >> bit));
				else if (din === undefined) {
					target.deselect(now!, false);
					selected = false;
					drive = undefined;
				}
				else {
					input = (input << 1) | Number(din);
					if (++bit === 8) {
						output = target.exchange(input, now!);
						bit = input = 0;
					}
				}
			}
			if (sck !== undefined) clock = sck;
			return drive !== previous;
		},
	});
}
