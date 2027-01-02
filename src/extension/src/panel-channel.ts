import { labelSettings } from './wire-labels.ts';
import { currentEnabled } from './current-markers.ts';
import type { InstrumentBinding } from './analyzer-device.ts';
import type { Board } from './board.ts';
import type { Electrical } from './circuit.ts';
import type { Input, Variation } from './environment.ts';
import type { Image } from './firmware.ts';
import type { MeterSelection } from './multimeter.ts';
import type { SchematicPage } from './schematic-page.ts';
import type { Observation } from './observation.ts';
import type { Simulation } from './session.ts';
import { solve } from './circuit.ts';
import { debugEnabled, debugState } from './debug.ts';
import { integrated } from './engine-profile.ts';
import { targets } from './firmware.ts';
import { logId, openLog, openMonitor, readings, resizeMonitor, telemetry, windowId } from './monitor.ts';
import type { GeneratorConfig } from '../../core/devices/signal-generator.ts';
import { generatorDefaults, generatorFields, generatorProfile } from '../../core/devices/signal-generator.ts';
import { WireEngine } from './signals/engine.ts';
import { meterSnapshot } from './multimeter.ts';
import { branchReadings, controllerReadings, displayReadings, resistorReadings, storageReadings } from './readings.ts';
import { definition } from './registry.ts';
import { logFormat } from './report.ts';
import { releaseAll } from './teardown.ts';

const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

interface Snapshot {
	generators?: ReadonlyMap<string, GeneratorConfig>;
	native?: SchematicPage;
	sim?: Simulation;
	acceptance: boolean;
	runState?: 'idle' | 'starting' | 'running' | 'paused' | 'stopping';
	runId?: string;
	sampleSeq?: number;
	control?: string;
	fault?: { message: string; hostState: string; solverState: string; at: string };
	standalone: boolean;
	hostActive: boolean;
	stalled: boolean;
	paused: boolean;
	wiringEdited: boolean;
	busy: boolean;
	prepared?: Board;
	image?: Image;
	images: ReadonlyMap<string, Image>;
	flashFaults?: ReadonlySet<string>;
	settings: Map<string, Input[]>;
	variations: Map<string, Variation>;
	electrical: Electrical;
}

type PanelRequest
	= | { type: 'debugMemory'; slot: number; uid: string; address: number }
		| { type: 'storagePage'; slot: number; uid: string; startedAt: string; address: number; lastProgram: boolean }
		| { type: 'logWindow'; slot: number; uid: string }
		| { type: 'logResize'; slot: number; width: number; height: number }
		| { type: 'pinWatch'; slot: number; uid: string; pins: number[] }
		| { type: 'watch'; slot: number; uid: string; targets: string[] }
		| { type: 'resize'; slot: number; width: number; height: number }
		| { type: 'poll'; slot: number; logs?: boolean; live?: boolean; meter?: MeterSelection }
		| { type: 'segment'; slot: number; startedAt: string; id: number; index: number }
		| { type: 'csv' | 'vcd'; slot: number; startedAt: string; id: number; threshold: number }
		| { type: 'export'; slot?: number; startedAt: string; format: 'txt' | 'jsonl'; raw?: boolean };

// Own display slots, refresh throttling, telemetry and user-initiated exports.
// This adapter never advances the processor or changes wiring.
const flashStatus = {
	saved: '已保存到本机',
	restored: '已恢复本机 Flash',
	session: '仅本次会话',
	exampleSaved: '已记住内置示例 · 重开时加载包内固件',
	exampleRestored: '已恢复内置示例 · 从包内固件启动',
};

function firmwareOptions(part: Board['mcu'], image?: Image) {
	const target = targets.get(part.profile);
	const terminalNames = Object.fromEntries([...target.terminals].map(([name, io]) => [io, name]));
	const unmappedPins: number[] = [];
	if (part.physical) {
		for (const { number, role } of definition(part.profile).pins) {
			const io = target.terminals.get(role);
			if (io !== undefined && !part.physical[number])
				unmappedPins.push(io);
		}
		unmappedPins.sort((a, b) => a - b);
	}
	return {
		boardChip: part.props['Manufacturer Part'],
		substitute: !!part.physical && part.props['Manufacturer Part'] !== definition(part.profile).match.mpn,
		terminalNames,
		unmappedPins,
		imageLabel: target.imageLabel,
		firmwareBuild: target.importer
			? {
					target: target.id,
					manifests: target.importer.manifests,
					extensions: target.extensions,
					flash: target.importer.flash?.defaults,
				}
			: null,
		firmwareSummary: [image?.summary, image?.flash ? flashStatus[image.flash] : ''].filter(Boolean).join(' · '),
		logFormat: logFormat(part.profile),
		firmwareHint: target.hint,
	};
}

export class PanelChannel {
	slots: string[] = [];
	private opened = new Set<number>();
	private opening = new Map<string, Promise<boolean | undefined>>();
	private logs = new Set<number>();
	private pins = new Map<string, { profile: string; pins: number[] }>();
	private logsUntil = 0;
	private lastPoll = 0;
	private memory?: { uid: string; image: Image; address: number };
	private watches = new Map<string, string[]>();
	private page?: SchematicPage;
	private history: Observation;
	private snapshot: () => Snapshot;

	constructor(history: Observation, snapshot: () => Snapshot) {
		this.history = history;
		this.snapshot = snapshot;
	}

	async close() {
		this.opening.clear();
		// On the start page Pro reports isIFrameAlreadyExist=false for a
		// still-visible floating panel. Close only IDs opened by this owner.
		const ids = [...Array.from(this.opened, windowId), ...Array.from(this.logs, logId)];
		this.opened.clear();
		this.logs.clear();
		this.pins.clear();
		this.slots = [];
		this.memory = undefined;
		this.page = undefined;
		this.watches.clear();
		await releaseAll(...ids.map(id => () => eda.sys_IFrame.closeIFrame(id)));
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

	async retireInstruments(view: SchematicPage) {
		for (const slot of this.opened) {
			const uid = this.slots[slot];
			if (/^@(scope|analyzer):/.test(uid) && !view.instrument(uid)) {
				await eda.sys_IFrame.closeIFrame(windowId(slot));
				this.opened.delete(slot);
				this.slots[slot] = '';
			}
		}
	}

	async show(uid: string) {
		const pending = this.opening.get(uid);
		if (pending) return pending;
		const request = this.open(uid);
		this.opening.set(uid, request);
		try { return await request; }
		finally {
			if (this.opening.get(uid) === request) this.opening.delete(uid);
		}
	}

	private async open(uid: string) {
		const state = this.snapshot();
		const device = integrated ? state.native?.instrument(uid) : undefined;
		const instrument = device?.kind ?? (integrated && uid === '@meter' ? 'meter' : undefined);
		const title = device ? device.body.ref + (device.kind === 'scope' ? ' · 示波器' : ' · 逻辑分析仪')
			: instrument === 'meter' ? '电压电流表'
			: !integrated && uid === '@analyzer' ? (state.standalone ? '波形与逻辑分析仪' : '逻辑分析仪')
			: this.history.devices.find(p => p.uid === uid)?.ref;
		if (!title)
			return;
		const slots = this.slots;
		const reserved = !slots.includes(uid);
		if (reserved) {
			const free = slots.indexOf('');
			if (free >= 0)
				slots[free] = uid;
			else if (slots.length >= 16)
				throw new Error('最多打开 16 个实例，请解除图页绑定后重试');
			else slots.push(uid);
		}
		const slot = slots.indexOf(uid);
		const model = integrated && state.native?.board.parts.find(p => p.uid === uid)?.model;
		const serial = model === 'MQTT' ? 'mqtt' : model === 'COM' ? 'com' : undefined;
		const heading = serial ? title + (serial === 'com' ? ' · PC 串口' : ' · 串口 MQTT') : title;
		try {
			await openMonitor(slot, heading, !!device, serial, instrument);
		}
		catch (error) {
			// Preserve preassigned MCU slots and the indices used by other panels.
			if (reserved && slots[slot] === uid && !this.logs.has(slot)) {
				slots[slot] = '';
				while (slots.at(-1) === '') slots.pop();
			}
			throw error;
		}
		if (this.slots !== slots || slots[slot] !== uid) {
			if (!this.slots[slot]) await eda.sys_IFrame.closeIFrame(windowId(slot));
			return;
		}
		this.opened.add(slot);
		this.publish();
		return true;
	}

	receive(command: PanelRequest) {
		const state = this.snapshot();
		if (command.type === 'storagePage') {
			const { uid, slot, startedAt, address, lastProgram } = command;
			const engine = state.sim?.engine;
			if (!(engine instanceof WireEngine) || state.busy || state.wiringEdited || !startedAt
				|| startedAt !== this.history.run?.startedAt || !Number.isInteger(slot) || !uid || this.slots[slot] !== uid
				|| typeof lastProgram !== 'boolean' || !Number.isSafeInteger(address) || address < 0 || address > 0x3FFF00 || address % 256)
				return;
			const chip = engine.peripherals.storage.get(uid);
			if (!chip?.inspectPage) return;
			// Only read the requested 256 bytes. Never include memory in regular
			// telemetry, circuit exports, logs or the firmware bank.
			return eda.sys_MessageBus.publish(`${telemetry}-storage-${slot}`, {
				uid, startedAt, address, lastProgram, page: chip.inspectPage(address, lastProgram),
			});
		}
		if (command.type === 'logResize') {
			const { slot, width, height } = command;
			if (!this.logs.has(slot) || !Number.isFinite(width) || !Number.isFinite(height))
				return;
			const viewport = eda.sys_Window.getViewportSize();
			return eda.sys_IFrame.modifyIFrame(logId(slot), {
				width: Math.min(viewport.width - 24, Math.max(292, Math.round(width))),
				height: Math.min(viewport.height - 80, Math.max(260, Math.round(height))),
			});
		}
		if (command.type === 'logWindow' || command.type === 'pinWatch') {
			const { slot, uid } = command;
			const part = (state.sim?.board ?? state.prepared)?.controllers.find(c => c.part.uid === uid)?.part;
			if (!Number.isInteger(slot) || !uid || this.slots[slot] !== uid || !part || state.busy)
				return;
			if (command.type === 'logWindow') {
				const slots = this.slots;
				return openLog(slot, part.ref).then(async () => {
					if (this.slots !== slots || slots[slot] !== uid) {
						if (!this.logs.has(slot)) await eda.sys_IFrame.closeIFrame(logId(slot));
						return;
					}
					this.logs.add(slot);
					this.publish();
				}).catch(e => tell(`无法打开独立固件日志 · ${errorText(e)}`));
			}
			const available = new Set(targets.get(part.profile).terminals.values());
			if (!Array.isArray(command.pins) || command.pins.length > available.size || command.pins.some(n => !available.has(n)))
				return;
			this.pins.set(uid, { profile: part.profile, pins: [...new Set(command.pins)] });
			this.publish();
			return;
		}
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
			return resizeMonitor(command.slot, !!state.native?.instrument(this.slots[command.slot]) && integrated, command.width, command.height);
		const owner = this.slots[command.slot ?? -1];
		const device = integrated ? state.native?.instrument(owner) : undefined;
		const recorder = device && this.history.recorderFor(device);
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
			if (device)
				return this.publishInstrument(device, command.slot, command.live !== false);
			const now = Date.now();
			if (command.logs && this.slots[command.slot])
				this.logsUntil = now + 1500;
			if (now - this.lastPoll >= 240) {
				this.lastPoll = now;
				this.publish(true);
			}
			return;
		}
		if (command.type === 'segment' && device && recorder && !state.wiringEdited && !!command.startedAt && command.startedAt === this.history.run?.startedAt) {
			const chunk = recorder.chunk(command.id, command.index);
			if (chunk)
				return eda.sys_MessageBus.publish(device.kind === 'scope' ? `${telemetry}-scope-segment` : `${telemetry}-segment`, { ...chunk, slot: command.slot, id: command.id, startedAt: command.startedAt });
			return;
		}
		if ((command.type === 'csv' || command.type === 'vcd') && device && recorder && !state.wiringEdited && !!command.startedAt && command.startedAt === this.history.run?.startedAt) {
			try {
				const ref = device.body.ref;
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
			const report = this.history.report(state.sim, command.startedAt, command.format, uid, command.raw === true);
			if (!report)
				return tell('运行记录已切换，请刷新后重试');
			const type = command.format === 'txt' ? 'text/plain' : 'application/x-ndjson';
			return eda.sys_FileSystem.saveFile(new Blob([report.content], { type }), report.name)
				.catch(e => tell(`日志未保存 ${errorText(e)}`));
		}
	}

	private publishInstrument(device: InstrumentBinding, slot: number, preview = true) {
		const state = this.snapshot();
		return eda.sys_MessageBus.publish(`${telemetry}-${device.kind}`, {
			slot,
			panels: this.slots.slice(),
			connected: !!state.native?.connected,
			paused: state.paused,
			startedAt: this.history.run?.startedAt,
			[device.kind]: {
				instrument: device.body,
				edited: state.wiringEdited,
				clips: state.wiringEdited ? [] : device.clips,
				...this.history.recorderFor(device).status(preview),
			},
		});
	}

	publish(poll = false) {
		const state = this.snapshot();
		const sim = state.sim;
		const board = sim?.board ?? state.prepared;
		if (state.busy || !board)
			return;
		const native = state.native;
		if (integrated && !poll && native) {
			for (const slot of this.opened) {
				const device = native.instrument(this.slots[slot]);
				if (device)
					this.publishInstrument(device, slot);
			}
		}
		const available = this.watchTargets(state, board);
		for (const [uid, saved] of this.pins) {
			if (!board.controllers.some(c => c.part.uid === uid && c.part.profile === saved.profile))
				this.pins.delete(uid);
		}
		const observations = (part: Board['mcu']) => {
			const selected = this.pins.get(part.uid)?.pins ?? [];
			const chip = sim?.processors?.find(cpu => cpu.binding.part.uid === part.uid);
			// Unwired terminals have register state but no solved analog node.
			const unconnected = chip
				? selected.filter(io => !chip.binding.gpio.has(io)).map((io) => {
						const pad = chip.cpu.pad(io);
						return { io, connected: false, drive: pad.high === pad.low ? null : pad.high, configuration: chip.cpu.pinConfiguration?.(io) };
					})
				: [];
			const flash = state.images.get(part.uid)?.flash;
			return { pinWatch: selected, unconnected, exampleSaved: flash === 'exampleSaved' || flash === 'exampleRestored',
				flashSaved: flash === 'restored' || flash === 'saved', flashFault: !!state.flashFaults?.has(part.uid) };
		};
		const selected = new Set(this.slots.filter(uid => available.has(uid)));
		for (const list of this.watches.values()) {
			for (const uid of list)
				selected.add(uid);
		}
		if (this.memory && (this.memory.uid !== board.mcu.uid || this.memory.image !== state.images.get(board.mcu.uid)))
			this.memory = undefined;
		const compact = integrated && poll && Date.now() > this.logsUntil;
		const phase = !board.analog && !state.images.size ? 'empty' : !sim ? 'armed' : state.paused ? 'paused' : 'running';
		const canDebug = integrated && board.controllers.length === 1 && debugEnabled(board.mcu.profile);
		const debug = canDebug && sim && state.paused && !state.acceptance && !state.wiringEdited
			? debugState(sim, board.mcu.uid, this.memory?.address)
			: undefined;
		const dc = sim?.state ?? solve(board, new Set(), 0, 0, state.electrical);
		eda.sys_MessageBus.publish(telemetry, {
			...readings(board, sim, state.settings, compact),
			generatorFields,
			generators: board.parts.filter(part => part.profile === generatorProfile).map(part => {
				const active = sim?.engine instanceof WireEngine ? sim.engine.peripherals.generators.get(part.uid) : undefined;
				return {
					uid: part.uid,
					config: state.generators?.get(part.uid) ?? generatorDefaults,
					reading: active?.snapshot(),
				};
			}),
			...this.history.snapshot(sim, integrated && poll, compact),
			controllers: board.controllers.length > 1
				? controllerReadings(board, sim, compact).map(c => ({
						...c,
						...observations(board.controllers.find(b => b.part.uid === c.uid)!.part),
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
			runState: state.runState ?? (state.hostActive ? (state.paused ? 'paused' : 'running') : 'idle'),
			runId: state.runId ?? null,
			sampleSeq: state.sampleSeq ?? 0,
			project: native?.map.project,
			frame: native?.map.frame,
			currentAnimation: currentEnabled(),
			wireLabels: labelSettings(),
			omitted: board.omitted?.map(p => p.ref),
			...(sim?.engine && 'portAlarms' in sim.engine && {
				portWarnings: sim.engine.portAlarms.messages(),
				portHistory: sim.engine.portAlarms.history(),
			}),
			control: state.control ?? 'prelude',
			fault: state.fault ?? null,
			...(!board.analog && { ...firmwareOptions(board.mcu, state.image), ...observations(board.mcu) }),
			...(canDebug && {
				debugEnabled: true,
				debug,
				debugEdited: state.wiringEdited,
			}),
			wiringEdited: state.wiringEdited,
			paused: state.paused && !!sim,
			connected: !!native?.connected,
			standalone: state.standalone,
			stepUs: sim?.engine?.stepUs ?? 10,
			hostActive: state.hostActive,
			stalled: state.hostActive && !!sim && !state.paused && state.stalled,
			integrated,
			direct: !!native,
			taps: [],
			measured: [],
			panels: this.slots.slice(),
			vdd: state.electrical.vdd,
			watches: Object.fromEntries(this.watches),
			loads: resistorReadings(board, dc.loads, !!sim && !state.wiringEdited),
			displays: state.wiringEdited ? [] : displayReadings(sim, selected),
			storage: state.wiringEdited ? [] : storageReadings(sim),
			branches: state.wiringEdited ? [] : branchReadings(sim, selected),
			coupled: !!sim?.engine,
			phase,
		});
	}
}
