// Public composition boundary for trusted hosts. Only CircuitIR, asset IDs and inputs are data.
import type { RuntimeCircuit, RuntimePart } from '../circuit/index.ts';
import type { AssetReader, DisplayFrame, Image, ModelEnvironment, PinDevice } from '../registry/index.ts';
import type { SolverFactory } from '../solver/index.ts';
import type { RuntimeSink } from '../runtime/engine.ts';
import { assembleCircuit, CircuitError } from '../circuit/index.ts';
import { isAssetId } from '../registry/resources.ts';
import { bootProcessors, freeProcessors, validateImages } from '../runtime/boot.ts';
import { advanceInstructions, inspectClock, inspectCore, readRam } from '../runtime/debug.ts';
import { Peripherals } from '../runtime/peripherals.ts';
import { circuitClock } from '../scheduler/processors.ts';
import { initialState, TimedEngine } from '../runtime/engine.ts';
import { createNodalSolver } from '../solver/index.ts';
import { withPower } from '../measurement/power.ts';

export * from '../registry/index.ts';
export { assembleCircuit, CircuitError, validateCircuit } from '../circuit/index.ts';
export type { CircuitIR, RuntimeCircuit, RuntimePart } from '../circuit/index.ts';

export const nodal = Object.freeze({ id: 'nodal', version: 1, create: createNodalSolver });

export interface Binding {
	uid: string;
	target: string;
	engine: string;
	asset: string;
}

export interface Experiment {
	circuit: unknown;
	firmware: readonly Binding[];
	asset: AssetReader;
}

export interface Input {
	uid: string;
	name: string;
	value: boolean | number | string;
}

export interface DeviceContext {
	board: RuntimeCircuit;
	part: RuntimePart;
	models: ModelEnvironment;
}

// Device reports are plain data. The desktop invoke sandbox may lack the
// browser clone API. Detach nested fields even there, without touching globals.
function deviceReading(value: Record<string, unknown>): Record<string, unknown> {
	return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

export interface DeviceDriver {
	validate?: (context: DeviceContext) => void;
	install: (context: DeviceContext & { bus: Peripherals; mhz: number }) => {
		set?: (name: string, value: Input['value']) => boolean;
		observe?: () => Record<string, unknown>;
		display?: () => DisplayFrame;
	};
}

export interface Assembly {
	models: ModelEnvironment;
	drivers?: ReadonlyMap<string, DeviceDriver>;
	solver?: SolverFactory;
}

export interface SessionOptions {
	pinDevices?: readonly PinDevice[];
	recorder?: RuntimeSink['recorder'] & { stop?: () => void };
}

export interface Budget {
	cancelled?: () => boolean;
	maxEvents?: number;
}

export function createAssembler({ models, drivers = new Map<string, DeviceDriver>(), solver = createNodalSolver }: Assembly) {
	async function prepare({ circuit, firmware, asset }: Experiment) {
		const assembled = assembleCircuit(circuit, models);
		const { board } = assembled;
		const devices = [];
		for (const part of board.parts) {
			const driver = drivers.get(part.profile);
			if (driver) {
				const context = { board, part, models };
				driver.validate?.(context);
				devices.push({ context, driver });
			}
			else if (board.sensors.includes(part) || part.model === 'connector' || part.model === 'display' || part.model === 'source' || part.model === 'storage') {
				throw new CircuitError('missing_model', part.uid, '缺少器件驱动 ' + part.profile);
			}
		}
		const images = new Map<string, Image>();
		const engines = new Map<string, string>();
		const bytes = new Map<string, Uint8Array>();
		// Retain the verified bytes between preflight and boot, including shared engines.
		async function read(id: string) {
			if (!isAssetId(id)) throw Error('无效资源标识 ' + id);
			if (!bytes.has(id)) {
				const data = await asset(id);
				if (!(data instanceof Uint8Array) || !data.length) throw Error('缺少资源 ' + id);
				bytes.set(id, Uint8Array.from(data));
			}
			return bytes.get(id)!.slice();
		}
		if (!Array.isArray(firmware)) throw Error('缺少固件绑定');
		for (const binding of firmware) {
			const part = board.controllers.find(c => c.part.uid === binding?.uid)?.part;
			if (!part || images.has(part.uid)) throw Error('未知或重复主控 ' + binding?.uid);
			const { target, engine, asset: file } = binding;
			if (models.targets.get(part.profile).id !== target) throw Error(part.uid + ' 固件目标不匹配');
			models.processors.get(engine, target);
			const pkg = models.describeEngine(engine);
			if (!pkg) throw Error('缺少引擎描述 ' + engine);
			images.set(part.uid, models.targets.bind(part, file, await read(file)));
			engines.set(part.uid, engine);
			for (const id of pkg.assets) await read(id);
		}
		if (!board.analog) validateImages(board, models, images);
		return { ...assembled, devices, images, engines, read };
	}

	async function validate(experiment: Experiment) {
		const { circuit, board, engines } = await prepare(experiment);
		return { circuit, warnings: board.warnings, engines: Object.fromEntries(engines) };
	}

	async function createSession(experiment: Experiment, options: SessionOptions = {}) {
		const { board, electrical, images, engines, read, devices } = await prepare(experiment);
		const cpus = board.analog ? new Map<string, ReturnType<typeof circuitClock>>() : await bootProcessors(board, models, images, read, engines);
		const cpu = board.analog ? circuitClock() : cpus.get(board.mcu.uid)!;
		const bus = new Peripherals();
		const adapters = new Map<string, ReturnType<DeviceDriver['install']>>();
		const sink: RuntimeSink = { state: initialState(), recorder: options.recorder };
		let engine: TimedEngine<Peripherals>;
		let stopped = false, advancing = false;
		function stop() {
			if (stopped) return;
			stopped = true;
			try {
				if (engine) {
					try { engine.stop(); }
					finally { cpu.free(); }
				}
				else {
					try { bus.stop(); }
					finally { freeProcessors(cpus); }
				}
			}
			finally { options.recorder?.stop?.(); }
		}
		try {
			for (const { context, driver } of devices)
				adapters.set(context.part.uid, driver.install({ ...context, bus, mhz: cpu.cycles_per_us() }));
			for (const device of options.pinDevices ?? []) bus.attach(board, device);
			engine = new TimedEngine(cpu, board, electrical, cpus, solver, bus);
			engine.runUntil(sink, 0);
		}
		catch (error) {
			stop();
			throw error;
		}

		function ready() {
			if (stopped) throw Error('会话已停止');
			if (advancing) throw Error('会话正在推进');
		}
		function setInput({ uid, name, value }: Input) {
			ready();
			if (name === 'closed' && typeof value === 'boolean') engine.setContact(uid, value);
			else if (typeof value === 'number' && board.parts.some(p => p.uid === uid && p.power)) engine.setPower(uid, name, value);
			else if (name === 'ohms' && typeof value === 'number') engine.setLoad(uid, value);
			else if (cpus.get(uid)?.setInput?.(name, value) !== true && adapters.get(uid)?.set?.(name, value) !== true) throw Error('无效激励 ' + uid + '.' + name);
		}
		// An 8 MHz CPU may yield once per tick. Allow a full 250 ms teaching step.
		function advanceTicks(end: number, { cancelled, maxEvents = 2_000_000 }: Budget = {}) {
			ready();
			if (!Number.isSafeInteger(end) || end < cpu.cycles()
				|| !Number.isSafeInteger(maxEvents) || maxEvents < 1) throw Error('目标时刻或事件预算无效');
			advancing = true;
			try {
				if (cancelled?.()) throw Error('运行已取消');
				let aborted = false;
				engine.runUntil(sink, end, undefined, count => {
					aborted = !!cancelled?.();
					return aborted || count >= maxEvents;
				});
				if (aborted) throw Error('运行已取消');
				if (cpu.cycles() !== end) throw Error('未达目标时刻，超出事件预算');
				for (const chip of cpus.values()) {
					if (chip.fault) throw Error(chip.fault);
				}
				return end / engine.clock.mhz;
			}
			catch (cause) {
				const at = cpu.cycles() / engine.clock.mhz;
				stop();
				throw new Error(String(cause) + ' · ' + at + ' µs', { cause });
			}
			finally { advancing = false; }
		}
		function advanceTo(us: number, budget?: Budget) {
			if (!Number.isSafeInteger(us)) throw Error('目标时刻或事件预算无效');
			return advanceTicks(us * engine.clock.mhz, budget);
		}
		function debugInfo() {
			ready();
			return board.controllers.map(({ part }) => {
				const target = models.targets.get(part.profile);
				const debug = cpus.get(part.uid)?.debug;
				return {
					uid: part.uid, target: target.id, architecture: target.architecture, engine: engines.get(part.uid),
					debug: debug ? {
						coreCount: debug.coreCount ?? 1, pcAlignment: debug.pcAlignment ?? 1,
						ram: debug.ram && { ...debug.ram }, runToPC: !!debug.pc, accesses: !!debug.accesses,
					} : null,
				};
			});
		}
		function inspect(uid: string, core = 0, memory?: { address: number; length: number }) {
			ready();
			const chip = cpus.get(uid);
			const debug = chip?.debug;
			if (!chip || !debug) throw Error('主控不存在或引擎未提供指令调试');
			const snapshot = inspectCore(debug, core);
			const clock = inspectClock(chip, snapshot.registers);
			return {
				uid, timeUs: clock.timeUs, ...snapshot, clock,
				...(memory && { memory: readRam(debug, memory.address, memory.length) }),
			};
		}
		function stepInstruction(uid: string, core = 0) {
			ready();
			const chip = cpus.get(uid);
			const { executed } = advanceInstructions(chip, advanceTicks, undefined, core);
			return { timeUs: cpu.cycles() / engine.clock.mhz, executed, accesses: chip?.debug?.accesses?.(core) };
		}
		function runToPC(uid: string, address: number, maxSteps: number, core = 0, budget?: Budget) {
			ready();
			const chip = cpus.get(uid);
			const result = advanceInstructions(chip, end => advanceTicks(end, budget), { address, maxSteps }, core);
			return { ...result, timeUs: cpu.cycles() / engine.clock.mhz };
		}
		function observe(memory: readonly { uid: string; address: number; bytes: number }[] = []) {
			ready();
			if (memory.length > 64) throw Error('单次至多观测 64 个内存位置');
			const readings = memory.map(({ uid, address, bytes }) => {
				if (![1, 2, 4].includes(bytes) || !Number.isSafeInteger(address) || address < 0 || address + bytes > 2 ** 32)
					throw Error('内存观测地址或长度无效');
				const debug = cpus.get(uid)?.debug;
				if (!debug) return { uid, address, bytes };
				const value = readRam(debug, address, bytes).bytes.reduceRight((n, byte) => 256 * n + byte, 0);
				return { uid, address, bytes, value };
			});
			const controllers = engine.clock.processors.map(p => [p.binding.part.uid, {
				ports: Object.fromEntries([...p.ports].map(([io, pad]) =>
					[io, { ...pad, level: p.levels.get(io), configuration: p.cpu.pinConfiguration?.(io) }])),
				uart: p.console.raw, uartDropped: p.console.rawDropped,
				...(p.cpu.uartObserved && { uartObserved: true }),
				interrupts: p.cpu.interruptCounts?.(),
				...(p.cpu.debug && { registers: p.cpu.debug.registers(), instructions: p.cpu.debug.retired() }),
			}] as const);
			const displays = [...adapters.values()].flatMap(adapter => adapter.display ? [adapter.display()] : []);
			return {
				...(displays.length && { displays }),
				timeUs: cpu.cycles() / engine.clock.mhz,
				...(readings.length > 0 && { memory: readings }),
				currentsMA: Object.fromEntries(sink.state.currents),
				// The same settled sample already holds the effective resistance and
				// signed P-to-N measurement. Never recompute it from the static IR.
				loads: sink.state.loads.map((load, i) => withPower({ ...load, ref: board.resistors[i].ref, path: '1 → 2' })),
				controllers: Object.fromEntries(controllers),
				devices: Object.fromEntries([...adapters].map(([uid, adapter]) => [uid, deviceReading(adapter.observe?.() ?? {})])),
				branches: engine.measurements().map(withPower), warnings: [...sink.state.warnings],
				omitted: board.omitted?.map(item => item.uid) ?? [],
			};
		}
		return { setInput, advanceTo, debugInfo, inspect, stepInstruction, runToPC, observe, stop, get stopped() { return stopped; } };
	}
	return { validate, createSession };
}
