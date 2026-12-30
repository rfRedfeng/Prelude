import type { Input } from './environment.ts';
import type { Image } from './firmware.ts';
import type { NativePage } from './native.ts';
import type { Observation } from './observation.ts';
import type { Simulation } from './session.ts';
import type { RuntimeConfig } from './timed-runtime.ts';
import { advanceInstructions, inspectClock, inspectCore, readRam } from '../../core/runtime/debug.ts';
import { WireEngine } from './signals/engine.ts';
import { adjustLoad } from './adjustments.ts';
import { defaults } from './circuit.ts';
import { targets } from './firmware.ts';
import { runInterval } from './port-session.ts';
import type { SramRequest } from './readings.ts';
import { observations, sramReading } from './readings.ts';
import { attachRecorder, createTimedRuntime } from './timed-runtime.ts';

interface Run {
	view: NativePage;
	file: string;
	sim?: Simulation;
	advancing: boolean;
	advancedUs: number;
}

// This clock only advances on request. It reads a converted page but never
// claims the editor clock, sends instrument frames or synthesizes host events.
export class Acceptance {
	private run?: Run;
	private history?: Observation;
	constructor(history?: Observation) {
		this.history = history;
	}

	get running() { return !!this.run; }
	get current() { return this.run?.sim; }

	private async verify(run: Run) {
		const { view } = run;
		const active = await view.active();
		if (this.run !== run)
			throw new Error('验收已停止');
		if (!active || view.connected || view.ownsOutput)
			throw new Error('已离开配对的仿真页或Prelude 仿真已启动');
	}

	async start(view: NativePage, image: Image, asset: (name: string) => Promise<Uint8Array>, inputs: Map<string, Input[]>, images?: ReadonlyMap<string, Image>, setup?: Pick<RuntimeConfig, 'electrical' | 'variations' | 'generators'>) {
		if (this.running)
			throw new Error('验收已经启动');
		if (!view?.map.project || !view.map.frame || !view.map.mcu
			|| (!view.map.direct && (!view.raw || !view.map.source || !view.map.target)))
			throw new Error('请先转换原图并完成仿真页绑定');
		const run: Run = { view, file: image?.name, advancing: false, advancedUs: 0 };
		this.run = run;
		let sim: Simulation | undefined;
		try {
			await this.verify(run);
			await view.rebuild();
			await this.verify(run);
			const board = view.board;
			if (!board.pinSimulation || board.mcu.id !== view.map.mcu || board.mcu.uid !== view.source.mcu.uid
				|| !targets.matches(image, board.mcu)) {
				throw new Error('仿真页、主控与固件不匹配，请重新转换和绑定');
			}
			// Start with the same setup as the interactive session. A test
			// may vary loads without writing through to the editor's settings.
			const settings = setup?.electrical ?? defaults();
			const electrical = { ...settings, resistance: new Map(settings.resistance) };
			sim = await createTimedRuntime({ board, image, images, asset, inputs, electrical, variations: setup?.variations, generators: setup?.generators });
			await this.verify(run);
			if (this.history) {
				this.history.syncInstruments(view.instruments);
				for (const device of view.instruments)
					attachRecorder(sim, this.history.recorderFor(device), device.clips);
			}
			// Resolve initial pad voltages at cycle zero before exposing results.
			runInterval(sim, 0, false);
			this.history?.start(image.name, []);
			run.sim = sim;
			return this.result();
		}
		catch (error) {
			if (this.run === run)
				this.run = undefined;
			sim?.engine?.stop();
			this.history?.stopRecorders();
			sim?.cpu.free();
			throw error;
		}
	}

	private ready() {
		const run = this.run;
		if (!run?.sim)
			throw new Error('验收尚未启动或已经停止');
		if (run.advancing)
			throw new Error('验收时钟正在推进');
		return { run, sim: run.sim };
	}

	set(ref: string, name: string, value: number) {
		const { sim } = this.ready();
		const resistor = sim.board.resistors.find(p => p.ref === ref);
		if (resistor) {
			if (name !== 'ohms')
				throw new Error('电阻仅接受 ohms');
			adjustLoad(sim, resistor.uid, value);
			return;
		}
		const sw = sim.board.switches.find(p => p.ref === ref);
		if (sw) {
			if (name !== 'closed' || (value !== 0 && value !== 1))
				throw new Error('开关仅接受 closed = 0 或 1');
			if (sim.closed.has(sw.uid) !== Boolean(value))
				sim.toggle(sw.uid);
			return;
		}
		const part = sim.board.sensors.find(p => p.ref === ref);
		const sensor = part && sim.sensorFor(part.uid);
		if (!sensor)
			throw new Error('找不到对应的可调器件');
		const field = sensor.inputs.find(i => i.name === name);
		if (!field || !Number.isFinite(value) || value < field.min || value > field.max)
			throw new Error('传感器字段或输入范围无效');
		const inputs = sensor.inputs.map(i => i === field ? { ...i, value } : i);
		sensor.environment.configure(sim.cpu.cycles() / sim.cpu.cycles_per_us(), inputs);
	}

	async debug(uid: string, op: 'inspect' | 'step' | 'runToPC', core = 0, address?: number) {
		const { run, sim } = this.ready();
		const engine = sim.engine;
		const cpu = sim.processors?.find(p => p.binding.part.uid === uid)?.cpu;
		const debug = cpu?.debug;
		if (!cpu || !debug || !(engine instanceof WireEngine))
			throw Error('请指定已加载调试内核的主控 UID');
		if (!['inspect', 'step', 'runToPC'].includes(op) || (op === 'step' && address !== undefined))
			throw Error('无效的调试操作或参数');
		if (op === 'runToPC' && (!debug.pc || typeof address !== 'number' || !Number.isSafeInteger(address)
			|| address < 0 || address > 0xffffffff || address % (debug.pcAlignment ?? 1)))
			throw Error('指令地址无效或未对齐');
		// Reject invalid parameters before taking the clock or closing a valid session.
		const before = inspectCore(debug, core);
		const memory = op === 'inspect' && address !== undefined ? readRam(debug, address, 16) : undefined;
		run.advancing = true;
		let progress;
		try {
			await this.verify(run);
			const start = cpu.cycles();
			if (op !== 'inspect') {
				const target = address === undefined ? undefined : { address, maxSteps: 1000 };
				progress = advanceInstructions(cpu, until => {
					engine.runUntil(sim, until);
					if (cpu.fault) throw Error(cpu.fault);
				}, target, core);
				this.history?.sample(sim);
				await this.verify(run);
			}
			run.advancedUs = (cpu.cycles() - start) / cpu.cycles_per_us();
		}
		catch (error) {
			if (this.run === run) this.stop();
			throw error;
		}
		finally { run.advancing = false; }
		const snapshot = progress ? inspectCore(debug, core) : before;
		return { ...this.result(), debug: {
			uid, coreCount: debug.coreCount ?? 1, pcAlignment: debug.pcAlignment ?? 1, ram: debug.ram,
			...snapshot, clock: inspectClock(cpu, snapshot.registers), memory, progress,
		} };
	}

	async advance(us: number) {
		const { run, sim } = this.ready();
		if (!Number.isSafeInteger(us) || us < 1 || us > 250000)
			throw new Error('每次推进 1 ～ 250000 整数微秒');
		run.advancing = true;
		try {
			await this.verify(run);
			const start = sim.cpu.cycles();
			const mhz = sim.cpu.cycles_per_us();
			const end = start + us * mhz;
			let now = start;
			// WireEngine can yield early at its wall-clock or event budget.
			// Always calculate the next slice from actual CPU progress.
			while (now < end) {
				const steps = (end - now) / (sim.engine!.stepUs * mhz);
				runInterval(sim, steps, false);
				const next = sim.cpu.cycles();
				if (next <= now || next > end || !Number.isSafeInteger(next))
					throw new Error('验收时钟未按预期推进');
				now = next;
				await this.verify(run);
			}
			run.advancedUs = (now - start) / mhz;
			this.history?.sample(sim);
		}
		catch (error) {
			if (this.run === run)
				this.stop();
			throw error;
		}
		finally { run.advancing = false; }
		return this.result();
	}

	result(memory?: SramRequest) {
		const { run, sim } = this.ready();
		return {
			mode: 'acceptance' as const,
			clock: 'independent' as const,
			nativeErc: 'not-run' as const,
			file: sim.board.controllers.length === 1 ? run.file : undefined,
			advancedUs: run.advancedUs,
			...observations(sim),
			...(memory && { memory: sramReading(sim, memory) }),
			instruments: (run.view.instruments ?? []).map(device => ({
				ref: device.body.ref,
				kind: device.kind,
				startedAt: this.history?.run?.startedAt,
				...this.history?.recorderFor(device).status(false),
			})),
		};
	}

	stop() {
		const run = this.run;
		const sim = run?.sim;
		this.run = undefined;
		try {
			if (sim && run)
				this.history?.finish(sim, run.file);
		}
		finally {
			sim?.engine?.stop();
			sim?.cpu.free();
		}
	}
}
