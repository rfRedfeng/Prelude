import type { Board } from '../board.ts';
import type { Electrical } from '../circuit.ts';
import type { TimedChip } from '../firmware.ts';
import type { Frame } from '../port-engine.ts';
import type { Wiring } from '../sensor.ts';
import type { Simulation } from '../session.ts';
import type { Capture } from './capture.ts';
import { resistance } from '../board.ts';
import { intensity } from '../devices.ts';
import { attr } from '../port-engine.ts';
import { Peripherals } from './peripherals.ts';
import { advanceInstructions } from '../../../core/runtime/debug.ts';
import { TimedEngine } from '../../../core/runtime/engine.ts';
import { solvers } from './solver.ts';

export function meterPins(board: Board, xml: string, order: string[], measured: ReadonlySet<string>, lights: ReadonlyMap<string, string>) {
	const tags = xml.match(/<item\s[^>]+>/g) ?? [];
	const resistors = tags.filter(t => attr(t, 'itemtype') === 'Resistor');
	const endpoints = new Map<string, string>();
	if (order.length !== resistors.length || order.length !== board.resistors.length || new Set(order).size !== order.length)
		throw new Error('示波器缺少电阻端点');
	for (const [i, tag] of resistors.entries()) {
		const id = attr(tag, 'CircId');
		const r = board.resistors.find(p => p.uid === order[i]);
		if (!r || !/^Resistor-\d+$/.test(id) || r.ohms !== resistance(attr(tag, 'Resistance')) || endpoints.has(`${id}-lPin`))
			throw new Error('探针电阻与图纸不符');
		endpoints.set(`${id}-lPin`, r.nets[1]);
		endpoints.set(`${id}-rPin`, r.nets[2]);
	}
	// Pro may export a shared scope reference as the LED terminal on
	// that net. Use this session's validated channels, even after a move
	// or reorder. The native lPin is A, while the board numbers K first.
	for (const led of board.leds) {
		const id = lights.get(led.uid);
		if (!id || !/^Led-\d+$/.test(id) || endpoints.has(`${id}-lPin`))
			throw new Error(`${led.ref} 示波器端点与本次灯体通道不一致`);
		endpoints.set(`${id}-lPin`, led.nets[2]);
		endpoints.set(`${id}-rPin`, led.nets[1]);
	}
	const pins = new Map<string, string>();
	for (const tag of tags.filter(t => attr(t, 'itemtype') === 'Probe')) {
		const target = attr(tag, 'voltMes');
		const net = /^Ground-\d+-Gnd$/.test(target) ? 'GND' : /^Rail-\d+-outnod$/.test(target) ? '3V3' : endpoints.get(target);
		if (net && (net === 'GND' || measured.has(net))) {
			const id = attr(tag, 'CircId');
			if (!/^Probe-\d+$/.test(id) || pins.has(`${id}-${target}`))
				throw new Error('示波器通道标识无效或重复');
			pins.set(`${id}-${target}`, net);
		}
	}
	for (const net of measured) {
		if (![...pins.values()].includes(net))
			throw new Error(`示波器与仿真网络 ${net} 的端点不一致，请检查探头与电阻端点`);
	}
	return pins;
}

// The adapter owns presentation, probe identities and the UI's time budget.
export class WireEngine extends TimedEngine<Peripherals, Board> {
	private meters: Map<string, string>;
	get sensor() { return this.board.sensors.length === 1 ? this.peripherals.sensors.get(this.board.sensors[0].uid) : undefined; }
	paused = false;
	stepUs = 10;
	lightSamples = new Map<string, [number, string]>();

	constructor(cpu: TimedChip, board: Board, settings: Electrical, wiring: Wiring | ReadonlyMap<string, Wiring> | undefined, meters = new Map<string, string>(), diagnostics?: Capture, cpus = new Map([[board.mcu.uid, cpu]]), createSolver = solvers.get()) {
		super(cpu, board, settings, cpus, createSolver, new Peripherals(board, wiring, cpu.cycles_per_us(), diagnostics));
		this.meters = meters;
	}

	setMeters(meters: Map<string, string>) {
		this.meters = meters;
	}

	runInterval(sim: Simulation, count: number, meters: boolean) {
		const packet: Frame = {};
		if (this.paused)
			return packet;
		const end = this.cpu.cycles() + Math.round(count * this.stepUs * this.clock.mhz);
		const deadline = Date.now() + 10;
		this.collect(sim, end, meters, packet,
			events => events >= 4096 || ((this.clock.processors.length > 1 || !(events % 32)) && Date.now() >= deadline));
		return packet;
	}

	// Keep the same solver, recorder and meter stream as ordinary playback.
	// A peripheral deadline can change the clock or wake a sleeping core.
	debugAdvance(sim: Simulation, meters: boolean, target?: number, core = 0) {
		const debug = this.cpu.debug;
		if (!this.paused || !debug?.pc || this.clock.processors.length !== 1)
			throw Error('指令调试需要一颗已暂停且支持调试的主控');
		const packet: Frame = {};
		const { steps, executed, reached } = advanceInstructions(this.cpu, (until) => {
			if (until <= this.cpu.cycles()) throw Error('调试时钟无法推进');
			this.collect(sim, until, meters, packet);
			if (this.cpu.fault) throw Error(this.cpu.fault);
		}, target === undefined ? undefined : { address: target, maxSteps: 1000 }, core);
		return { packet, steps, executed, reached, pc: debug.pc(core) };
	}

	private collect(sim: Simulation, end: number, meters: boolean, packet: Frame, yieldAt?: (events: number) => boolean) {
		this.runUntil(sim, end, (ps, { v, floating }) => {
			if (meters) {
				for (const [key, name] of this.meters) {
					const voltage = v.get(name);
					if (voltage !== undefined && Number.isFinite(voltage) && !floating.has(name))
						(packet[key] ??= []).push([ps, voltage]);
				}
			}
			for (const led of this.board.leds)
				this.lightSamples.set(led.uid, [ps, String(intensity(sim.state.currents.get(led.uid)!, led))]);
		}, yieldAt);
	}
}
