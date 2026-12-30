import type { PinPort } from '../contracts/index.ts';
import type { Branch, CircuitSolver } from './solver.ts';

// Finite Thevenin drivers participate in the same solve as the external
// components. Positive current flows out of the chip into the circuit.
const defaultOutput = 30;
const defaultPull = 45000;
export interface PadReading {
	volts: number | null;
	drive: number | null;
	ma: number;
	quality: 'valid' | 'floating' | 'transition';
}

export class PinChannel {
	private gpio: ReadonlyMap<number, string>;
	private port: PinPort;
	levels = new Map<number, boolean>();
	private volts = new Map<number, number | null>();
	ports = new Map<number, PadReading>();

	private pads = new Map<number, ReturnType<PinPort['pad']>>();

	constructor(gpio: ReadonlyMap<number, string>, port: PinPort) {
		this.gpio = gpio;
		this.port = port;
	}

	stamp(branches: Branch[]) {
		for (const [io, net] of this.gpio) {
			const pad = this.port.pad(io);
			const outputOhms = pad.outputOhms ?? defaultOutput;
			const pullOhms = pad.pullOhms ?? defaultPull;
			if ((pad.high && pad.low) || !(outputOhms > 0 && pullOhms > 0) || !Number.isFinite(outputOhms + pullOhms))
				throw Error('引脚驱动状态或阻抗无效 · ' + io);
			this.pads.set(io, pad);
			if (pad.pullUp)
				branches.push({ a: net, b: '3V3', r: pullOhms, drop: 0 });
			if (pad.pullDown)
				branches.push({ a: net, b: 'GND', r: pullOhms, drop: 0 });
			if (pad.high || pad.low)
				branches.push({ a: net, b: pad.high ? '3V3' : 'GND', r: outputOhms, drop: 0 });
		}
	}

	// Peripherals and GPIO reads both see the solved local terminal.
	sample(network: CircuitSolver, now?: number) {
		for (const [io, name] of this.gpio) {
			this.levels.set(io, network.digital(name));
			this.volts.set(io, network.voltage(name, 'GND'));
		}
		return this.port.receive(this.levels, this.volts, network.v.get('3V3')!, now) === true;
	}

	measure({ v: voltage, floating }: CircuitSolver) {
		const vdd = voltage.get('3V3')!;
		for (const [io, net] of this.gpio) {
			const pad = this.pads.get(io)!;
			const outputOhms = pad.outputOhms ?? defaultOutput;
			const pullOhms = pad.pullOhms ?? defaultPull;
			const volts = voltage.get(net)!;
			const drive = pad.high ? vdd : pad.low ? 0 : null;
			const amps = (drive === null ? 0 : (drive - volts) / outputOhms)
				+ (pad.pullUp ? (vdd - volts) / pullOhms : 0)
				- (pad.pullDown ? volts / pullOhms : 0);
			const quality = floating.has(net) ? 'floating' : volts > 0.25 * vdd && volts < 0.75 * vdd ? 'transition' : 'valid';
			this.ports.set(io, { volts: quality === 'floating' ? null : volts, drive, ma: Math.abs(amps) < 1e-10 ? 0 : amps * 1000, quality });
		}
	}
}
