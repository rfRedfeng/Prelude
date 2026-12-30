import type { Board } from './board.ts';
import type { Electrical } from './circuit.ts';
import type { Input, Variation } from './environment.ts';
import type { Image } from './firmware.ts';
import type { MeterSelection } from './multimeter.ts';
import type { NativePage } from './native.ts';
import type { Observation } from './observation.ts';
import type { Simulation } from './session.ts';
import { solve } from './circuit.ts';
import { courseOptions, courseStops } from './course-firmware.ts';
import { debugEnabled, debugState } from './debug.ts';
import { integrated } from './engine-router.ts';
import { exampleOptions } from './firmware-examples.ts';
import { targets } from './firmware.ts';
import { openMonitor, readings, resizeMonitor, telemetry, windowId } from './monitor.ts';
import { meterSnapshot } from './multimeter.ts';
import { branchReadings, controllerReadings, displayReadings, resistorReadings } from './readings.ts';
import { definition } from './registry.ts';
import { logFormat } from './report.ts';

const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

interface Snapshot {
	native?: NativePage;
	sim?: Simulation;
	acceptance: boolean;
	standalone: boolean;
	hostActive: boolean;
	stalled: boolean;
	paused: boolean;
	wiringEdited: boolean;
	busy: boolean;
	prepared?: Board;
	image?: Image;
	images: ReadonlyMap<string, Image>;
	settings: Map<string, Input[]>;
	variations: Map<string, Variation>;
	electrical: Electrical;
}

type PanelRequest
	= | { type: 'debugMemory'; slot: number; uid: string; address: number }
		| { type: 'watch'; slot: number; uid: string; targets: string[] }
		| { type: 'resize'; slot: number; width: number; height: number }
		| { type: 'poll'; slot: number; logs?: boolean; live?: boolean; meter?: MeterSelection }
		| { type: 'segment'; slot: number; startedAt: string; id: number; index: number }
		| { type: 'csv' | 'vcd'; slot: number; startedAt: string; id: number; threshold: number }
		| { type: 'export'; slot?: number; startedAt: string; format: 'txt' | 'jsonl' };

// Own display slots, refresh throttling, telemetry and user-initiated exports.
// This adapter never advances the processor or changes wiring.
function firmwareOptions(part: Board['mcu'], image?: Image) {
	const target = targets.get(part.profile);
	const terminalNames = Object.fromEntries([...target.terminals].map(([name, io]) => [io, name]));
	return {
		boardChip: part.props['Manufacturer Part'],
		substitute: !!part.physical && part.props['Manufacturer Part'] !== definition(part.profile).match.mpn,
		...exampleOptions(target.id, integrated, terminalNames, image?.example),
		terminalNames,
		imageLabel: target.imageLabel,
		logFormat: logFormat(part.profile),
		firmwareHint: target.hint,
	};
}

export class PanelChannel {
	slots: string[] = [];
	private opened = new Set<number>();
	private logsUntil = 0;
	private lastPoll = 0;
	private memory?: { uid: string; image: Image; address: number };
	private watches = new Map<string, string[]>();
	private page?: NativePage;
	private history: Observation;
	private snapshot: () => Snapshot;

	constructor(history: Observation, snapshot: () => Snapshot) {
		this.history = history;
		this.snapshot = snapshot;
	}

	async close() {
		// On the start page Pro reports isIFrameAlreadyExist=false for a
		// still-visible floating panel. Close only IDs opened by this owner.
		for (const slot of this.opened)
			await eda.sys_IFrame.closeIFrame(windowId(slot));
		this.opened.clear();
		this.slots = [];
		this.memory = undefined;
		this.page = undefined;
		this.watches.clear();
	}

	// A panel owns its watch list. Never infer interest from a GPIO transition,
	// a designator, the first controller or the list of open device windows.
	private watchTargets(state: Snapshot, board: Board) {
		if (this.page !== state.native || state.wiringEdited) {
			this.page = state.native;
			this.memory = undefined;
			this.watches.clear();
		}
		const owners = new Set(board.controllers.map(c => c.part.uid));
		const targets = new Set(board.parts.map(p => p.uid).filter(uid => !owners.has(uid)));
		for (const [owner, list] of this.watches) {
			const valid = list.filter(uid => targets.has(uid));
			if (!owners.has(owner) || !this.slots.includes(owner) || !valid.length)
				this.watches.delete(owner);
			else if (valid.length !== list.length)
				this.watches.set(owner, valid);
		}
		return targets;
	}

	async show(uid: string) {
		const state = this.snapshot();
		const instrument = integrated && uid === '@scope' ? 'scope' : integrated && uid === '@meter' ? 'meter' : undefined;
		const title = instrument === 'scope' ? `${state.native?.scope?.ref ?? 'SC'} · 示波器` : instrument === 'meter' ? '电压电流表' : uid === '@analyzer' ? (integrated ? `${state.native?.analyzer?.ref ?? 'LA1'} · 逻辑分析仪` : state.standalone ? '波形与逻辑分析仪' : '逻辑分析仪') : this.history.devices.find(p => p.uid === uid)?.ref;
		if (!title)
			return;
		if (!this.slots.includes(uid)) {
			if (this.slots.length >= 16)
				throw new Error('最多打开 16 个实例，请解除图页绑定后重试');
			this.slots.push(uid);
		}
		const slot = this.slots.indexOf(uid);
		const model = integrated && state.native?.board.parts.find(p => p.uid === uid)?.model;
		const serial = model === 'MQTT' ? 'mqtt' : model === 'COM' ? 'com' : undefined;
		const heading = serial ? title + (serial === 'com' ? ' · PC 串口' : ' · 串口 MQTT') : title;
		if (!await openMonitor(slot, heading, integrated && (uid === '@analyzer' || uid === '@scope'), serial, instrument))
			throw new Error('窗口不可用');
		this.opened.add(slot);
		this.publish();
		return true;
	}

	receive(command: PanelRequest) {
		const state = this.snapshot();
		if (command.type === 'watch') {
			const board = state.sim?.board ?? state.prepared;
			const { slot, uid, targets } = command;
			if (!board || state.busy || state.wiringEdited || !Number.isInteger(slot) || !uid || this.slots[slot] !== uid
				|| !board.controllers.some(c => c.part.uid === uid)
				|| !Array.isArray(targets) || targets.length > board.parts.length) {
				return;
			}
			const allowed = this.watchTargets(state, board);
			const list = [...new Set(targets)];
			if (list.length !== targets.length || list.some(id => !allowed.has(id)))
				return;
			if (list.length)
				this.watches.set(uid, list);
			else
				this.watches.delete(uid);
			this.publish();
			return;
		}
		if (command.type === 'debugMemory') {
			const board = state.sim?.board;
			const image = state.images.get(command.uid);
			if (!integrated || !board || !image || board.controllers.length !== 1 || !state.paused || state.acceptance
				|| state.busy || state.wiringEdited || !Number.isInteger(command.slot) || !command.uid
				|| this.slots[command.slot] !== command.uid || board.mcu.uid !== command.uid
				|| !debugEnabled(board.mcu.profile) || !Number.isSafeInteger(command.address)
				|| command.address < 0 || command.address > 0xFFFFFFFF) {
				return;
			}
			this.memory = { uid: command.uid, image, address: command.address };
			this.publish();
			return;
		}
		if (command.type === 'resize' && Number.isInteger(command.slot) && this.slots[command.slot])
			return resizeMonitor(command.slot, ['@analyzer', '@scope'].includes(this.slots[command.slot]) && integrated, command.width, command.height);
		const owner = this.slots[command.slot ?? -1];
		const scope = integrated && owner === '@scope';
		const recorder = scope ? this.history.scopeRecorder : this.history.recorder;
		if (command.type === 'poll') {
			if (state.busy)
				return;
			if (integrated && owner === '@meter') {
				const board = state.sim?.board ?? state.prepared;
				if (!board || !state.native)
					return;
				return eda.sys_MessageBus.publish(`${telemetry}-meter`, {
					panels: this.slots.slice(),
					edited: state.wiringEdited,
					paused: state.paused,
					startedAt: this.history.run?.startedAt,
					...meterSnapshot(board, state.wiringEdited ? [] : state.native.terminals, state.wiringEdited ? undefined : state.sim, command.meter ?? {}),
				});
			}
			if (scope) {
				return eda.sys_MessageBus.publish(`${telemetry}-scope`, {
					panels: this.slots.slice(),
					connected: !!state.native?.connected,
					paused: state.paused,
					startedAt: this.history.run?.startedAt,
					scope: this.scopeStatus(command.live !== false),
				});
			}
			if (integrated && owner === '@analyzer') {
				return eda.sys_MessageBus.publish(`${telemetry}-analyzer`, {
					panels: this.slots.slice(),
					connected: !!state.native?.connected,
					paused: state.paused,
					startedAt: this.history.run?.startedAt,
					analyzer: this.instrumentStatus(command.live !== false),
				});
			}
			const now = Date.now();
			if (command.logs && this.slots[command.slot])
				this.logsUntil = now + 1500;
			if (now - this.lastPoll >= 240) {
				this.lastPoll = now;
				this.publish(true);
			}
			return;
		}
		if (command.type === 'segment' && (scope || owner === '@analyzer') && !!command.startedAt && command.startedAt === this.history.run?.startedAt) {
			const chunk = recorder.chunk(command.id, command.index);
			if (chunk)
				return eda.sys_MessageBus.publish(scope ? `${telemetry}-scope-segment` : `${telemetry}-segment`, { ...chunk, id: command.id, startedAt: command.startedAt });
			return;
		}
		if ((command.type === 'csv' || command.type === 'vcd') && (scope || owner === '@analyzer') && !!command.startedAt && command.startedAt === this.history.run?.startedAt) {
			try {
				const ref = scope ? state.native?.scope?.ref ?? 'SC1' : state.native?.analyzer?.ref ?? 'LA1';
				const blob = recorder.export(command.id, command.type, command.threshold);
				return eda.sys_FileSystem.saveFile(blob, `${ref}-${command.startedAt.replace(/\D/g, '')}-${command.id}.${command.type}`)
					.catch(e => tell(`波形未保存 ${errorText(e)}`));
			}
			catch (e) { return tell(errorText(e)); }
		}
		if (command.type === 'export' && (command.format === 'txt' || command.format === 'jsonl')) {
			const uid = this.slots[command.slot ?? 0];
			if (state.native && !state.native.board.controllers.some(c => c.part.uid === uid))
				return tell('请在主控面板导出固件日志');
			const report = this.history.report(state.sim, command.startedAt, command.format, uid);
			if (!report)
				return tell('运行记录已切换，请刷新后重试');
			const type = command.format === 'txt' ? 'text/plain' : 'application/x-ndjson';
			return eda.sys_FileSystem.saveFile(new Blob([report.content], { type }), report.name)
				.catch(e => tell(`日志未保存 ${errorText(e)}`));
		}
	}

	private scopeStatus(preview = true) {
		const state = this.snapshot();
		return {
			instrument: state.native?.scope,
			edited: state.wiringEdited,
			clips: state.native?.scopeClips ?? [],
			...this.history.scopeRecorder.status(preview),
		};
	}

	private instrumentStatus(preview = true) {
		const state = this.snapshot();
		return {
			instrument: state.native?.analyzer,
			edited: state.wiringEdited,
			terminals: state.native?.analyzer ? [] : state.native?.terminals,
			clips: state.native?.clips,
			...this.history.recorder.status(preview),
		};
	}

	publish(poll = false) {
		const state = this.snapshot();
		const sim = state.sim;
		const board = sim?.board ?? state.prepared;
		if (state.busy || !board)
			return;
		const native = state.native;
		const available = this.watchTargets(state, board);
		const selected = new Set(this.slots.filter(uid => available.has(uid)));
		for (const list of this.watches.values()) {
			for (const uid of list)
				selected.add(uid);
		}
		if (this.memory && (this.memory.uid !== board.mcu.uid || this.memory.image !== state.images.get(board.mcu.uid)))
			this.memory = undefined;
		const compact = integrated && poll && Date.now() > this.logsUntil;
		const phase = !state.images.size ? 'empty' : !sim ? 'armed' : state.paused ? 'paused' : 'running';
		const canDebug = integrated && board.controllers.length === 1 && debugEnabled(board.mcu.profile);
		const debug = canDebug && sim && state.paused && !state.acceptance && !state.wiringEdited
			? debugState(sim, board.mcu.uid, this.memory?.address)
			: undefined;
		const dc = sim?.state ?? solve(board, new Set(), 0, 0, state.electrical);
		eda.sys_MessageBus.publish(telemetry, {
			...readings(board, sim, state.settings, compact),
			...this.history.snapshot(sim, integrated && poll, compact),
			controllers: board.controllers.length > 1
				? controllerReadings(board, sim, compact).map(c => ({
						...c,
						...firmwareOptions(board.controllers.find(b => b.part.uid === c.uid)!.part, state.images.get(c.uid)),
						file: state.images.get(c.uid)?.name ?? '',
						previous: sim || compact ? undefined : this.history.previousFor(c.uid),
					}))
				: undefined,
			compact,
			variation: board.sensors.length === 1 ? state.variations.get(board.sensors[0].uid) : undefined,
			variations: Object.fromEntries(state.variations),
			file: state.image?.name ?? '',
			emptyValues: integrated && !sim && !state.hostActive ? native?.emptyValues : undefined,
			acceptance: state.acceptance,
			...firmwareOptions(board.mcu, state.image),
			...(canDebug && {
				debugEnabled: true,
				debug,
				debugEdited: state.wiringEdited,
				courseExamples: courseOptions(targets.get(board.mcu.profile).id),
				debugPoints: courseStops(state.images.get(board.mcu.uid)),
			}),
			wiringEdited: state.wiringEdited,
			paused: state.paused && !!sim,
			connected: !!native?.connected,
			standalone: state.standalone,
			nativeMeters: !!native?.forwardMeters,
			stepUs: sim?.engine?.stepUs ?? 10,
			hostActive: state.hostActive,
			stalled: state.hostActive && !!sim && !state.paused && state.stalled,
			integrated,
			direct: !!native?.map.direct,
			hostPaused: !integrated && !!native?.ownsOutput,
			nativeLights: state.hostActive && !!native?.lights.size,
			measured: native?.measured ?? [],
			panels: this.slots.slice(),
			taps: native?.taps ?? [],
			oscilloscope: !poll && integrated && this.slots.includes('@scope') ? this.scopeStatus() : undefined,
			analyzer: !poll && integrated && this.slots.includes('@analyzer') ? this.instrumentStatus() : undefined,
			vdd: state.electrical.vdd,
			watches: Object.fromEntries(this.watches),
			loads: resistorReadings(board, dc.loads, !!sim && !state.wiringEdited),
			displays: state.wiringEdited ? [] : displayReadings(sim, selected),
			branches: state.wiringEdited ? [] : branchReadings(sim, selected),
			coupled: !!sim?.engine,
			phase,
		});
	}
}
