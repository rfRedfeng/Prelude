import type { GeneratorConfig } from '../../core/devices/signal-generator.ts';
import type { PinDevice } from './signals/processor-port.ts';
import type { Board } from './board.ts';
import type { Electrical } from './circuit.ts';
import type { Input, Variation } from './environment.ts';
import type { Image, TimedChip } from './firmware.ts';
import type { MqttTransport } from './mqtt/transport.ts';
import type { MqttBinding } from './signals/mqtt-device.ts';
import type { Clip, Recorder } from './signals/recorder.ts';
import { solve } from './circuit.ts';
import { circuitClock } from '../../core/scheduler/processors.ts';
import { bootProcessors, freeProcessors } from '../../core/runtime/boot.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { Simulation } from './session.ts';
import { WireEngine } from './signals/engine.ts';
import { solvers } from './signals/solver.ts';

export interface RuntimeConfig {
	generators?: ReadonlyMap<string, GeneratorConfig>;
	pinDevices?: readonly PinDevice[];
	solver?: string;
	mqtt?: ReadonlyMap<string, MqttBinding>;
	mqttTransport?: (binding?: MqttBinding) => MqttTransport;
	comBaud?: ReadonlyMap<string, number>;
	engines?: ReadonlyMap<string, string>;
	board: Board;
	image?: Image;
	images?: ReadonlyMap<string, Image>;
	asset: (name: string) => Promise<Uint8Array>;
	electrical: Electrical;
	inputs: ReadonlyMap<string, Input[]>;
	variations?: ReadonlyMap<string, Variation>;
	meters?: Map<string, string>;
}

export function attachRecorder(sim: Simulation, recorder: Recorder, clips: Clip[]) {
	const connected = clips.length >= 2 && clips.some(c => c.channel === 'GND');
	recorder.begin(connected ? clips : []);
	if (!connected)
		return;
	// Independent trigger windows, same electrical solution and exact same clock.
	const other = sim.recorder;
	sim.recorder = !other ? recorder : {
		observe(ps, v, floating) {
			other.observe(ps, v, floating);
			recorder.observe(ps, v, floating);
		},
		advance(ps) {
			other.advance(ps);
			recorder.advance(ps);
		},
	};
}

// A single assembly path for pin-level execution. Host time and command-driven
// time are mutually exclusive clients of the same model and processor registry.
export async function createTimedRuntime(config: RuntimeConfig) {
	const { board, electrical, image } = config;
	const factory = solvers.get(config.solver);
	const initial = solve(board, new Set(), 0, 0, electrical);
	const images = new Map(config.images ?? (image ? [[image.uid, image]] : []));
	if (board.analog ? images.size || image : !image || images.get(board.mcu.uid) !== image)
		throw new Error('固件与索引主控不匹配');
	const cpus = board.analog ? new Map<string, TimedChip>() : await bootProcessors(board, legacyEnvironment, images, config.asset, config.engines);
	let engine: WireEngine | undefined;
	try {
		const cpu = board.analog ? circuitClock() : cpus.get(board.mcu.uid)!;
		engine = new WireEngine(cpu, board, electrical, initial.wirings, config.meters, undefined, cpus, factory);
		for (const device of config.pinDevices ?? [])
			engine.peripherals.attach(board, device);
		for (const [uid, generator] of engine.peripherals.generators) {
			const setup = config.generators?.get(uid);
			if (setup) generator.configure(setup);
		}
		const sim = new Simulation(board, cpu, image?.bytes ?? new Uint8Array(), electrical, engine, initial);
		for (const [uid, file] of images)
			sim.files.set(uid, file.name);
		sim.sensor = engine.sensor;
		for (const [uid, sensor] of engine.peripherals.sensors) {
			const fields = config.inputs.get(uid);
			if (fields)
				sensor.environment.configure(0, fields, config.variations?.get(uid));
		}
		engine.peripherals.startConnectors(board, cpu.cycles_per_us(), config.mqtt, config.mqttTransport, config.comBaud);
		return sim;
	}
	catch (error) {
		if (engine) {
			try { engine.stop(); }
			finally { engine.cpu.free(); }
		}
		else freeProcessors(cpus);
		throw error;
	}
}
