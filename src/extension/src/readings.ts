import { contacts } from '../../core/devices/power.ts';
import type { Board, ControllerBinding } from './board.ts';
import type { Simulation } from './session.ts';
import { withPower } from '../../core/measurement/power.ts';
import { targets } from './firmware.ts';
import { intensity } from './devices.ts';

function padReadings(binding: ControllerBinding, sim?: Simulation) {
	const { gpio, part } = binding;
	const core = sim?.processors?.find(c => c.binding.part.uid === part.uid);
	const primary = sim?.board.mcu.uid === part.uid;
	const enabled = !core && primary ? sim.enabled : 0;
	const levels = core?.levels ?? (primary ? sim.state.levels : undefined);
	const ports = core?.ports ?? (primary ? sim.state.ports : undefined);
	const out = !core && primary ? sim.out : 0;
	const pins = new Set(gpio.keys());
	for (let i = 0; i < 32; i++) {
		if ((enabled >> i) & 1)
			pins.add(i);
	}
	return [...pins].sort((a, b) => a - b).map((io) => {
		const output = core ? core.ports.get(io)?.drive != null : io < 32 && Boolean((enabled >> io) & 1);
		const sampledHigh = !sim?.engine && output ? Boolean((out >> io) & 1) : levels?.get(io);
		const pad = ports?.get(io);
		const quality = pad && 'quality' in pad ? pad.quality : undefined;
		const known = !quality || quality === 'valid';
		const mode = !sim ? '—' : output ? '输出' : sampledHigh === undefined ? '高阻' : '输入';
		const configuration = core?.cpu.pinConfiguration?.(io);
		return { io, ...ports?.get(io), configuration, connected: gpio.has(io), mode, high: known ? sampledHigh ?? null : null, sampledHigh };
	});
}

export function controllerReadings(board: Board, sim?: Simulation, compact = false) {
	return board.controllers.map((binding) => {
		const { part } = binding;
		const core = sim?.processors?.find(c => c.binding.part.uid === part.uid);
		const log = core?.console ?? (part.uid === board.mcu.uid ? sim?.console : undefined);
		return {
			uid: part.uid,
			ref: part.ref,
			profile: part.profile,
			pins: padReadings(binding, sim),
			uart: compact ? undefined : log?.raw ?? '',
			firmwareLog: compact ? undefined : log?.snapshot(),
		};
	});
}

// Only publish display values to the extension's private bus. Firmware bytes
// remain inside the controller and never enter the diagram or the iframe.
export function readings(board: Board, sim?: Simulation, settings?: ReadonlyMap<string, { name: string; value: number }[]>, compact = false) {
	const sensors = board.sensors.map(({ uid, ref }) => {
		const device = sim?.sensorFor(uid);
		return {
			uid,
			ref,
			inputs: device?.inputs ?? settings?.get(uid) ?? [],
			reads: device?.reads ?? 0,
			wiring: device?.wiring,
			events: device?.environment.events.slice(-48) ?? [],
		};
	});
	return {
		ref: board.analog ? '电路' : board.mcu.ref,
		mcuUid: board.analog ? '' : board.mcu.uid,
		sensor: sensors.length === 1 ? sensors[0] : null,
		sensors,
		us: sim ? sim.cpu.cycles() / sim.cpu.cycles_per_us() : 0,
		switches: contacts(board).map(p => ({ uid: p.uid, ref: p.ref, ...(p.power && { power: sim?.engine && 'power' in sim.engine ? sim.engine.power(p.uid) ?? p.power : p.power }), closed: sim?.closed.has(p.uid) ?? null })),
		leds: board.leds.map((p) => {
			const ma = sim?.state.currents.get(p.uid);
			const brightness = ma === undefined ? null : intensity(ma, p);
			const meanMA = sim?.visuals?.led(p.uid);
			const visualBrightness = meanMA === undefined ? brightness : intensity(meanMA, p);
			return { uid: p.uid, ref: p.ref, ma: ma ?? null, brightness, meanMA, visualBrightness, lit: brightness !== null && brightness > 0 };
		}),
		pins: board.analog ? [] : padReadings(board.controllers[0], sim),
		warnings: sim?.state.warnings ?? board.warnings,
		trace: sim?.trace ?? [],
		uart: compact ? undefined : sim?.uart ?? '',
	};
}

// Rendering is opt-in for panels. Explicit snapshots return all attached displays.
export function displayReadings(sim?: Simulation, selected?: ReadonlySet<string>) {
	if (!sim?.engine || !('peripherals' in sim.engine) || selected?.size === 0)
		return [];
	return [...sim.engine.peripherals.displays].flatMap(([uid, snapshot]) => !selected || selected.has(uid) ? [snapshot()] : []);
}

export function storageReadings(sim?: Simulation) {
	if (!sim?.engine || !('peripherals' in sim.engine)) return [];
	return [...sim.engine.peripherals.storage].map(([uid, device]) => ({ uid, ...device.snapshot() }));
}

export function branchReadings(sim?: Simulation, selected?: ReadonlySet<string>) {
	if (!sim?.engine || !('measurements' in sim.engine) || selected?.size === 0)
		return [];
	return sim.engine.measurements(selected).map(withPower);
}

// Branch directions are expressed in physical pin numbers, even when a
// custom symbol reverses the two pins of the model.
export function resistorReadings(board: Board, loads: Simulation['state']['loads'], sampled = true) {
	const resistors = new Map(board.resistors.map(p => [p.uid, p]));
	return loads.map((load) => {
		const part = resistors.get(load.uid);
		const path = `${part?.physical?.['1'] ?? '1'} → ${part?.physical?.['2'] ?? '2'}`;
		return withPower({ ...load, ref: part?.ref, path, ...(!sampled && { drop: null, ma: null }) });
	});
}

export interface SramRequest { ref: string; address: number; bytes: number }

export function sramReading(sim: Simulation, request: SramRequest) {
	const { ref, address, bytes } = request;
	const part = sim.board.controllers.find(c => c.part.ref === ref)?.part;
	const cpu = sim.processors?.find(c => c.binding.part.uid === part?.uid)?.cpu;
	if (!part || !cpu?.debug) throw new Error('该主控尚未提供 SRAM 读回');
	if (!Number.isSafeInteger(address) || address < 0x20000000 || !Number.isSafeInteger(bytes)
		|| bytes < 1 || bytes > 128 || address + bytes > 0x20000000 + (targets.get(part.profile).sramBytes ?? 0))
		throw new Error('请输入主 SRAM 内的起址，每次可读取 1～128 字节');
	return { ref, address, bytes: Array.from({ length: bytes }, (_, index) => cpu.debug!.peek(address + index)) };
}

// Explicit snapshots only. Do not advance either clock to answer a read.
export function observations(sim: Simulation) {
	const { us, leds, pins, switches, sensors, warnings } = readings(sim.board, sim);
	const displays = displayReadings(sim);
	const generators = sim.engine && 'peripherals' in sim.engine
		? Object.fromEntries([...sim.engine.peripherals.generators].map(([uid, source]) => [uid, source.snapshot()]))
		: {};
	const devices = sensors.map(({ uid, ref, reads, inputs, wiring }) => ({
		uid,
		ref,
		reads,
		address: wiring?.addr,
		inputs: inputs.map(i => ({ ...i })),
	}));
	return {
		controllers: controllerReadings(sim.board, sim).map(c => ({
			ref: c.ref,
			uid: c.uid,
			file: sim.files.get(c.uid),
			profile: c.profile,
			pins: c.pins,
			uart: c.uart?.slice(-4096),
			log: c.firmwareLog?.lines.slice(-40),
		})),
		loads: resistorReadings(sim.board, sim.state.loads),
		branches: branchReadings(sim),
		...(sim.engine && 'portAlarms' in sim.engine && { portHistory: sim.engine.portAlarms.history() }),
		...(displays.length && { displays }),
		...(Object.keys(generators).length && { generators }),
		storage: storageReadings(sim),
		us,
		leds,
		pins: sim.board.controllers.length === 1 ? pins : undefined,
		switches,
		sensor: devices.length === 1 ? devices[0] : null,
		sensors: devices,
		log: sim.board.controllers.length === 1 ? sim.console.lines.slice(-40) : undefined,
		uart: sim.board.controllers.length === 1 ? sim.uart.slice(-4096) : undefined,
		warnings: warnings.slice(),
		...(sim.board.omitted?.length && { partial: true, omitted: sim.board.omitted.map(p => p.ref) }),
	};
}
