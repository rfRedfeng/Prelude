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

	private positive = '3V3';
	private negative = 'GND';
	// Current reaching VDD through the active high-side driver/pull-up.
	// Keep the per-pin peak separate from normal sinking to ground.
	reverseIo = -1;
	reverseMa = 0;
	sourceMa = 0;
	sinkMa = 0;

	connectSupply(positive: string, negative: string) {
		this.positive = positive;
		this.negative = negative;
	}

	powered = true;
	private pads = new Map<number, ReturnType<PinPort['pad']>>();

	constructor(gpio: ReadonlyMap<number, string>, port: PinPort) {
		this.gpio = gpio;
		this.port = port;
	}

	stamp(branches: Branch[]) {
		for (const [io, net] of this.gpio) {
			const pad: ReturnType<PinPort['pad']> = this.powered ? this.port.pad(io) : { high: false, low: false, pullUp: false, pullDown: false };
			const outputOhms = pad.outputOhms ?? defaultOutput;
			const pullOhms = pad.pullOhms ?? defaultPull;
			if ((pad.high && pad.low) || !(outputOhms > 0 && pullOhms > 0) || !Number.isFinite(outputOhms + pullOhms))
				throw Error('引脚驱动状态或阻抗无效 · ' + io);
			this.pads.set(io, pad);
			if (pad.pullUp)
				branches.push({ a: net, b: this.positive, r: pullOhms, drop: 0 });
			if (pad.pullDown)
				branches.push({ a: net, b: this.negative, r: pullOhms, drop: 0 });
			if (pad.high || pad.low)
				branches.push({ a: net, b: pad.high ? this.positive : this.negative, r: outputOhms, drop: 0 });
		}
	}

	// Peripherals and GPIO reads both see the solved local terminal.
	sample(network: CircuitSolver, now?: number) {
		if (!this.powered) { this.levels.clear(); return false; }
		const fixed = this.positive === '3V3' && this.negative === 'GND' && !network.dynamicVdd;
		const vdd = fixed ? network.v.get('3V3')! : (network.voltage(this.positive, this.negative) ?? 0);
		for (const [io, name] of this.gpio) {
			const volts = network.voltage(name, this.negative);
			const ratio = volts === null || vdd <= 0 ? 0 : volts / vdd;
			this.levels.set(io, fixed ? network.digital(name) : ratio >= 0.75 || (ratio > 0.25 && !!this.levels.get(io)));
			this.volts.set(io, volts);
		}
		return this.port.receive(this.levels, this.volts, vdd, now) === true;
	}

	measure({ v: voltage, floating }: CircuitSolver) {
		this.sourceMa = this.sinkMa = this.reverseMa = 0;
		this.reverseIo = -1;
		const ground = voltage.get(this.negative) ?? 0;
		const vdd = voltage.get(this.positive)! - ground;
		for (const [io, net] of this.gpio) {
			const pad = this.pads.get(io)!;
			const outputOhms = pad.outputOhms ?? defaultOutput;
			const pullOhms = pad.pullOhms ?? defaultPull;
			const volts = voltage.get(net)! - ground;
			const drive = pad.high ? vdd : pad.low ? 0 : null;
			const source = (vdd - volts) * ((pad.high ? 1 / outputOhms : 0) + (pad.pullUp ? 1 / pullOhms : 0));
			const sink = volts * ((pad.low ? 1 / outputOhms : 0) + (pad.pullDown ? 1 / pullOhms : 0));
			if (this.powered && !floating.has(net) && -source * 1000 > this.reverseMa) {
				this.reverseMa = -source * 1000;
				this.reverseIo = io;
			}
			this.sourceMa += source * 1000;
			this.sinkMa += sink * 1000;
			const amps = source - sink;
			const quality = floating.has(net) ? 'floating' : volts > 0.25 * vdd && volts < 0.75 * vdd ? 'transition' : 'valid';
			this.ports.set(io, { volts: quality === 'floating' ? null : volts, drive, ma: Math.abs(amps) < 1e-10 ? 0 : amps * 1000, quality });
		}
	}
}
