import { contacts } from '../../core/devices/power.ts';
import type { CircuitSolver } from '../../core/solver/solver.ts';
import { CurrentVisuals } from './current-visuals.ts';
import type { Board } from './board.ts';
import type { TimedChip } from './firmware.ts';
import type { PortEngine } from './port-engine.ts';
import type { Sensor } from './sensor.ts';
import type { WireEngine } from './signals/engine.ts';
import type { Recorder } from './signals/recorder.ts';
import { defaults, solve } from './circuit.ts';
import { FirmwareLog, FirmwareStopped } from './firmware-log.ts';
import { deviceModel } from './registry.ts';
import { checkImage } from './signals/c3-image.ts';

export interface Cpu {
	cosim_push_inbound: (name: string, frame: Uint8Array) => void;
	cosim_attach: (quantumUs: number) => void;
	cosim_take_outbound: () => Uint8Array;
	cosim_service: () => void;
	cosim_has_consumer: () => boolean;
	run_batch: (count: number) => string;
	needs_restart: () => boolean;
	load_default_rom: () => void;
	load_firmware: (bytes: Uint8Array) => void;
	run_until: (cycles: number) => string;
	cycles: () => number;
	cycles_per_us: () => number;
	faulted: () => boolean;
	gpio_state: () => Uint32Array;
	gpio_set_input: (pin: number, high: boolean) => void;
	free: () => void;
}

export { checkImage, maxImage } from './signals/c3-image.ts';

interface Sample {
	simUs: number;
	pins: Record<number, { volts: number | null; drive: number | null; ma: number }>;
	vdd: number;
	resistance: Record<string, number>;
}

export class Simulation {
	files = new Map<string, string>();
	get processors() { return this.engine && 'clock' in this.engine ? this.engine.clock.processors : undefined; }
	private others = new Map<string, Sample[]>();
	samplesFor(uid: string) {
		return uid === this.board.mcu.uid ? this.samples : this.others.get(uid) ?? [];
	}

	meter?: {
		key: string;
		observe: (us: number) => void;
		read: (us: number) => { coverageUs: number; mean: (number | null)[] };
	};

	analysisSample?: (us:number) => void;
	recorder?: Pick<Recorder, 'observe' | 'advance'>;
	board: Board;
	engine?: PortEngine | WireEngine;
	cpu: Cpu | TimedChip;
	closed = new Set<string>();
	sensor?: Sensor | WireEngine['sensor'];
	sensorFor(uid: string) {
		return this.engine && 'peripherals' in this.engine
			? this.engine.peripherals.sensors.get(uid)
			: this.board.sensors[0]?.uid === uid ? this.sensor : undefined;
	}

	contacts = new Map<string, ReturnType<typeof deviceModel>>();
	state: ReturnType<typeof solve>;
	out = 0;
	enabled = 0;
	console = new FirmwareLog();
	get uart() { return this.console.raw; }
	trace: string[] = [];

	electrical = defaults();
	samples: Sample[] = [];
	sampleCount = 0;
	readonly visuals?: CurrentVisuals;

	constructor(board: Board, cpu: Cpu | TimedChip, bytes: Uint8Array, electrical = defaults(), engine?: PortEngine | WireEngine, initial?: ReturnType<typeof solve>) {
		this.electrical = electrical;
		this.board = board;
		this.cpu = cpu;
		for (const p of contacts(board)) if (p.power?.enabled) this.closed.add(p.uid);
		for (const sw of board.switches) this.contacts.set(sw.uid, deviceModel(sw.profile));
		this.state = initial ?? solve(board, this.closed, 0, 0, electrical);
		this.engine = engine;
		if (engine && 'clock' in engine && (board.leds.length || board.powerPads)) this.visuals = new CurrentVisuals(board);
		if (engine && 'clock' in engine && engine.clock.processors.length)
			this.console = engine.clock.processors[0].console;
		if (engine) {
			this.state.ports.clear();
			this.state.levels.clear();
			for (const load of this.state.loads) load.ma = load.drop = null;
			return;
		}
		if (!('load_default_rom' in cpu))
			throw new Error('C3 未绑定时钟');
		checkImage(bytes);
		cpu.load_default_rom();
		cpu.load_firmware(bytes);
		this.sync();
	}

	recordSample(simUs: number, net?: CircuitSolver) {
		if (net) this.visuals?.observe(simUs, this, net);
		this.meter?.observe(simUs);
		this.analysisSample?.(simUs);
		this.sampleCount++;
		const resistance = Object.fromEntries(this.electrical.resistance);
		const vdd = this.electrical.vdd;
		this.samples.push({ simUs, pins: Object.fromEntries(this.state.ports), vdd, resistance });
		if (this.samples.length > 256)
			this.samples.shift();
		if (this.processors && this.processors.length > 1) {
			for (let i = 1; i < this.processors.length; i++) {
				const { binding, ports } = this.processors[i];
				const uid = binding.part.uid;
				const samples = this.others.get(uid) ?? [];
				samples.push({ simUs, pins: Object.fromEntries(ports), vdd, resistance });
				if (samples.length > 256)
					samples.shift();
				this.others.set(uid, samples);
			}
		}
	}

	sync(electrical = this.electrical) {
		if (this.engine || !('gpio_state' in this.cpu))
			throw new Error('电气联算不允许注入直流估算值');
		const next = solve(this.board, this.closed, this.out, this.enabled, electrical);
		for (const io of this.state.levels.keys()) {
			if (!next.levels.has(io))
				throw new Error(`GPIO${io} 变为悬空，请检查上拉或下拉`);
		}
		this.state = next;
		this.electrical = electrical;
		this.recordSample(this.cpu.cycles() / this.cpu.cycles_per_us());
		for (const [io, high] of next.levels) this.cpu.gpio_set_input(io, high);
		const t = (this.cpu.cycles() / this.cpu.cycles_per_us()).toFixed(1);
		const levels = [...next.levels].map(([pin, high]) =>
			`IO${pin}${(this.enabled >> pin) & 1 ? '出' : '入'}${Number(high)}`);
		for (let io = 0; io < 22; io++) {
			if ((this.enabled & (1 << io)) && !this.board.gpio.has(io))
				levels.push(`IO${io}出${(this.out >> io) & 1}（未接）`);
		}
		this.trace.push(`${t} µs  ${levels.join(' ')}`);
		if (this.trace.length > 12)
			this.trace.shift();
	}

	toggle(uid: string) {
		const contact = this.contacts.get(uid);
		if (!contact && !this.board.parts.some(p => p.uid === uid && p.power))
			throw new Error('未绑定开关');
		const previous = this.closed.has(uid);
		const state = contact?.transact({ action: 'Checked', value: !previous }) ?? { closed: !previous };
		try {
			this.engine?.setContact(uid, state.closed);
			if (state.closed)
				this.closed.add(uid);
			else this.closed.delete(uid);
			if (!this.engine)
				this.sync();
		}
		catch (error) {
			contact?.transact({ action: 'Checked', value: previous });
			if (previous)
				this.closed.add(uid);
			else this.closed.delete(uid);
			throw error;
		}
	}

	// Sample only at bounded instruction intervals. Hold each observed transition for the UI.
	advance(budget = 131072) {
		if (this.engine || !('gpio_state' in this.cpu))
			throw new Error('固件时钟由电气内核控制');
		if (this.sensor && 'advance' in this.sensor) {
			this.sensor.advance(chunk => this.console.append(chunk));
			const [out, , enabled] = this.cpu.gpio_state();
			if (enabled !== this.enabled || (out & enabled) !== this.out) {
				this.enabled = enabled;
				this.out = out & enabled;
				this.sync();
			}
			return false;
		}
		while (budget > 0) {
			const cycles = Math.min(512, budget);
			const before = this.cpu.cycles();
			this.console.append(this.cpu.run_until(cycles));
			if (this.cpu.faulted() || this.cpu.cycles() !== before + cycles)
				throw new FirmwareStopped(`固件异常停止\n${this.uart.slice(-300)}`);
			budget -= cycles;
			const [out, , enabled] = this.cpu.gpio_state();
			if (enabled !== this.enabled || (out & enabled) !== this.out) {
				this.enabled = enabled;
				this.out = out & enabled;
				this.sync();
				return true;
			}
		}
		return false;
	}
}
