import { contacts } from '../../core/devices/power.ts';
import type { ActionReceipt, Origin, Request, RunState } from './automation.ts';
import type { Board } from './board.ts';
import type { Input, Variation } from './environment.ts';
import type { ImageCommand } from './firmware-files.ts';
import type { Image } from './firmware.ts';
import type { SchematicPage } from './schematic-page.ts';
import type { Simulation } from './session.ts';
import { adjust, adjustLoad } from './adjustments.ts';
import { advanceInstructions, inspectClock, inspectCore, readRam } from '../../core/runtime/debug.ts';
import type { GeneratorConfig } from '../../core/devices/signal-generator.ts';
import { generatorConfig, generatorProfile } from '../../core/devices/signal-generator.ts';
import { isAnalyzer } from './analyzer-device.ts';
import { PROTOCOL_VERSION, respond, REPLY_TOPIC_V2 } from './automation.ts';
import { releaseAll } from './teardown.ts';
import { BindingPanel } from './binding-panel.ts';
import { defaults, solve } from './circuit.ts';
import { ComPanel } from './com-panel.ts';
import { debugEnabled } from './debug.ts';
import { EditorTicker } from './editor-ticker.ts';
import { integrated, topic } from './engine-profile.ts';
import { FlashUnavailable } from './flash-store.ts';
import { completeImages, FirmwareBank, localFlash, selectProcessor } from './firmware-bank.ts';
import { asset, imageFor, isImageCommand } from './firmware-files.ts';
import { withBuildReceipt } from './firmware-import.ts';
import { FirmwareStopped } from './firmware-log.ts';
import { targets } from './firmware.ts';
import { clockId, openClock } from './monitor.ts';
import { MqttPanel } from './mqtt-panel.ts';
import { edaMqttTransport, edaTcpMqttTransport } from './mqtt/transport.ts';
import { Observation } from './observation.ts';
import { PanelChannel } from './panel-channel.ts';
import { showPinGuide } from './pin-guide.ts';
import { runInterval } from './port-session.ts';
import { busAdapter, definition } from './registry.ts';
import { isScope } from './scope-device.ts';
import { RemoteCoordinator } from './remote.ts';
import { readSourceSimulation } from './source-simulation.ts';
import type { SramRequest } from './readings.ts';
import { observations, sramReading } from './readings.ts';
import { toggleLabels } from './wire-labels.ts';
import { toggleCurrent } from './current-markers.ts';
import { WireEngine } from './signals/engine.ts';
import { EmptyValues } from './simulation-values.ts';
import { attachRecorder, createTimedRuntime } from './timed-runtime.ts';

export const tag = 'prelude-page-v1';
const mouse = `${tag}-mouse`;
let runSeq = 0;
const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const info = (text: string, title: string) => eda.sys_Dialog.showInformationMessage(text, title);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const selected = () => eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
type RunAction = 'startPrelude' | 'pausePrelude' | 'resumePrelude' | 'stopPrelude';
type AnalysisMenu = 'analysisSetup' | 'analysisStatic' | 'analysisTransient' | 'analysisSweep' | 'analysisPwm' | 'analysisPid' | 'analysisPlant' | 'analysisBus' | 'analysisReport' | 'analysisOff';
export type Command = AnalysisMenu | RunAction | 'map' | 'toggleCurrent' | 'toggleVoltageLabels' | 'toggleCurrentLabels' | 'quickProbe' | import('./circuit-analysis.ts').CircuitView | Extract<ImageCommand, string> | 'analyzer' | 'meter' | 'step' | 'trace' | 'inspect' | 'stop' | 'unload' | 'clock';

// Menu actions may run in separate extension contexts. Only the active page owns
// the clock and image. Serialize rendering, refresh and disposal in that context.
export class Controller {
	native?: SchematicPage;
	private mapping?: BindingPanel;
	private bench?: import('./analysis/workbench.ts').Workbench;
	private circuitAnalysis?: import('./circuit-analysis.ts').CircuitAnalysis;
	private probe?: import('./quick-probe.ts').QuickProbe;
	private analysisPanel?: import('./analysis/workbench.ts').AnalysisPanel;

	private analysisGeneration = 0;
	private readonly onDispose?: () => void;

	cancelProgress() {
		this.analysisGeneration++;
	}

	interrupt(q: Request) {
		const view = this.native;
		if (!view || this.disposed || (q.protocolVersion !== undefined && q.protocolVersion !== PROTOCOL_VERSION)
			|| !this.runId || q.params?.runId !== this.runId || q.params.frame !== view.map.frame
			|| (q.params.project && q.params.project !== view.map.project)) return;
		if (q.method === 'stop' || (q.method === 'analysis' && q.params.analysis?.op === 'disable'))
			this.cancelProgress();
	}

	private async analysisTools() {
		const { Workbench } = await import('./analysis/workbench.ts');
		return this.bench ??= new Workbench();
	}

	// Only a paused run needs an explicit refresh for a temporary overlay.
	// Use the normal queue and the original tab, without advancing the engine.
	private repaintPaused(view:SchematicPage) {
		const {sim, runId} = this;
		if (sim && this.runState === 'paused') void this.enqueue(async () => {
			if (sim === this.sim && runId === this.runId && view === this.native && !this.wiringEdited)
				await view.renderDisplays(sim, true, runId, this.sampleSeq);
		});
	}

	private readingContext() {
		const view = this.native;
		const { sim, runId } = this;
		return {
			sim, runId, state: this.runState,
			active: () => view?.active() ?? Promise.resolve(false),
			valid: () => !!view && !this.disposed && !this.wiringEdited
				&& this.native === view && this.sim === sim && this.runId === runId,
		};
	}

	private analysisContext() {
		const view = this.native!;
		const runId = this.runId;
		const generation = this.analysisGeneration;
		const valid = () => generation === this.analysisGeneration && !this.disposed && this.runId === runId && this.native === view && !this.wiringEdited;
		return {
			startPaused:async () => {
				if (this.debugOwner || this.runState !== 'idle') throw Error('请先结束当前运行或调试');
				await this.startRun('panel',{paused:true});
				return this.analysisContext();
			},
			board:view.board, sim:this.sim, runId, state:this.runState, sheet:view.sheetVersion ?? '', randomized:this.variations,
			active:async () => valid() && await view.active() && valid(),
			advance:(us:number) => this.advanceRun(us,runId,valid),
			input:(ref:string,name:string,value:number) => this.inputRun(ref,name,value,runId),
		};
	}

	private async openAnalysis(command:string) {
		try {
			if (command === 'analysisOff') {
				this.bench?.reset();
				return tell('分析已关闭，已释放波形和基线');
			}
			const { AnalysisPanel } = await import('./analysis/workbench.ts');
			this.analysisPanel ??= new AnalysisPanel();
			await this.analysisPanel.open(command.slice(8).toLowerCase());
		}
		catch (e) { tell(errorText(e)); }
	}

	control: ISYS_MessageBusTask;
	sim?: Simulation;
	prepared?: Board;
	private readonly firmware: FirmwareBank;
	private mqtt = new MqttPanel();
	private com = new ComPanel();
	imagesForCheck(tab: string) {
		return !this.disposed && this.native?.map.target === tab ? this.firmware.imagesForCheck() : undefined;
	}

	private get image() {
		return this.native && this.firmware.images.get(this.native.board.mcu.uid);
	}

	private readonly ticker: EditorTicker;
	queue = Promise.resolve();
	paused = false;
	disposed = false;
	revision = 0;
	holdUntil = 0;
	private lastPick?: { id: string; time: number };
	private pendingPower = new Map<string, ReturnType<typeof setTimeout>>();
	private cancelPowerPick(uid?: string) {
		for (const [key, timer] of this.pendingPower) {
			if (uid && key !== uid) continue;
			clearTimeout(timer);
			this.pendingPower.delete(key);
		}
	}
	private settings = new Map<string, Input[]>();
	private generators = new Map<string, GeneratorConfig>();
	private variations = new Map<string, Variation>();
	history = new Observation();
	private remote: RemoteCoordinator = new RemoteCoordinator(this.history, () => ({
		setInput: (uid, name, value) => {
			const result = adjust({ type: 'input', uid, name, value }, {
				session: this.sim,
				board: this.native!.board,
				standalone: this.standalone,
				electrical: this.electrical,
				settings: this.settings,
				variations: this.variations,
				record: msg => this.history.record(msg),
			});
			if (result?.kind !== 'sensor')
				throw new Error(result?.kind === 'error' ? result.message : '未能设置传感器');
		},
		view: this.native,
		host: this.hostActive || !!this.sim || !!this.native?.connected,
		runState: this.runState,
		runId: this.runId,
		lastRunId: this.lastRunId,
		runControl: this.runControl,
		sampleSeq: this.sampleSeq,
		fault: this.fault,
		lastAction: this.lastAction,
		playback: this.hostActive ? this.sim : undefined,
		stalled: this.ticker.stalled,
		paused: this.paused,
		busy: this.disposed,
		inputs: this.settings,
		generators: this.generators,
		electrical: this.electrical,
		variations: this.variations,
		images: this.firmware.images,
		sourceBindings: view => this.sourceBindings(view),
		open: uid => this.monitor(uid),
		asset,
		example: (action, part) => imageFor(action, part),
		bind: async (part, image) => {
			await this.firmware.program(part, image);
			if (image)
				this.history.record(`${part.ref} 绑定镜像 · ${image.name}`);
			this.sendReadings();
		},
		startRun: (origin, options) => this.startRun(origin, options),
		pauseRun: (origin, expectedRunId) => this.pauseRun(origin, expectedRunId),
		resumeRun: (origin, expectedRunId) => this.resumeRun(origin, expectedRunId),
		stopRun: (origin, expectedRunId) => this.stopRun(origin, expectedRunId),
		closePage: async () => {
			const frame = this.native?.map.frame;
			const prevRunId = this.runId ?? null;
			await this.dispose();
			return { closed: true, frame, stoppedRunId: prevRunId };
		},
		advanceRun: (us, expectedRunId) => this.advanceRun(us, expectedRunId),
		debugRun: (uid, op, core, address, expectedRunId) => this.debugRun(uid, op, core, address, expectedRunId),
		inputRun: (ref, name, value, expectedRunId) => this.inputRun(ref, name, value, expectedRunId),
		analysis: async (request, id) => {
			this.assertRunId(id);
			if (this.inputsBlocked()) throw Error('请等待内核就绪并确认当前接线');
			return (await this.analysisTools()).command(this.analysisContext(),request);
		},
		resultRun: (memory, expectedRunId) => this.resultRun(memory, expectedRunId),
		captureRun: (ref, ms, expectedRunId) => this.captureRun(ref, ms, expectedRunId),
		samplesRun: (ref, startedAt, id, index, expectedRunId) => this.samplesRun(ref, startedAt, id, index, expectedRunId),
	}));

	private panels = new PanelChannel(this.history, () => ({
		native: this.native,
		prepared: this.prepared,
		image: this.image,
		images: this.firmware.images,
		flashFaults: this.firmware.faults,
		sim: this.sim,
		acceptance: false,
		runState: this.runState,
		runId: this.runId,
		sampleSeq: this.sampleSeq,
		control: this.runControl,
		fault: this.fault,
		busy: this.disposed,
		wiringEdited: this.wiringEdited,
		standalone: this.standalone,
		hostActive: this.hostActive,
		stalled: this.ticker.stalled,
		paused: this.paused,
		settings: this.settings,
		generators: this.generators,
		variations: this.variations,
		electrical: this.electrical,
	}));

	private electrical = defaults();
	private hostActive = false;
	private runState: RunState = 'idle';
	private runId?: string;
	private lastRunId?: string;
	private runControl?: Origin;
	private sampleSeq = 0;
	private startGeneration = 0;
	private advancing = false;
	private fault?: { message: string; hostState: string; solverState: string; at: string };
	private lastAction?: ActionReceipt;
	private debugOwner?: string;
	private hostRevision = 0;
	private wiringEdited = false;
	private reviewPending = false;

	get standalone() {
		return false;
	}


	constructor(onDispose?: () => void, tabImages?: Map<string, Image>) {
		this.firmware = new FirmwareBank(localFlash(), tell, tabImages);
		this.onDispose = onDispose;
		this.ticker = new EditorTicker(`${tag}-schematic`, valid => this.enqueue(async () => {
			if (!valid())
				return;
			await this.tick();
			this.schedule();
		}));
		this.control = eda.sys_MessageBus.subscribe(topic, (command) => {
			if (typeof command === 'object' && command) {
				if (integrated && (command.type === 'mqtt' || command.type === 'com')) {
					const panel = command.type === 'mqtt' ? this.mqtt : this.com;
					const view = this.native;
					if (!view || this.disposed)
						return;
					if (command.action === 'poll')
						return panel.receive(command, this.panels.slots, view.board, this.sim, false);
					return this.enqueue(async () => {
						if (this.disposed || this.native !== view || !await view.active())
							return;
						panel.receive(command, this.panels.slots, view.board, this.sim, this.wiringEdited || (this.hostActive && !this.sim));
					});
				}
				if (command.frame === this.native?.map.frame && command.project === this.native?.map.project
					&& command.runId === this.runId && ((command.type === 'bar' && command.action === 'stopPrelude')
					|| (command.type === 'transport' && command.action === 'stopPrelude' && Number.isInteger(command.slot)
						&& this.panels.slots[command.slot] === command.uid && this.native?.board.controllers.some(c => c.part.uid === command.uid))
					|| (command.type === 'analysis' && command.op === 'disable'))) this.cancelProgress();
				if (command.type === 'rpc')
					return this.request(command.q);
				if (['storagePage', 'resize', 'poll', 'segment', 'vcd', 'csv', 'export', 'debugMemory', 'watch', 'pinWatch', 'logWindow', 'logResize'].includes(command.type))
					return this.panels.receive(command);
				return this.enqueue(async () => {
					if (!this.native || !await this.native.active())
						return;
					if (command.type === 'analysis') {
						if (this.analysisPanel) await this.analysisPanel.receive(command,this.analysisContext(),await this.analysisTools(),this.native.map);
						return;
					}
					if (command.type === 'bar') {
						const { frame, project } = this.native.map;
						if (command.frame !== frame || command.project !== project || command.runId !== (this.runId ?? null)) return;
						if (['startPrelude', 'pausePrelude', 'resumePrelude', 'stopPrelude', 'step', 'toggleCurrent', 'toggleVoltageLabels', 'toggleCurrentLabels'].includes(command.action))
							await this.execute(command.action);
						return;
					}
					if (command.type === 'select')
						this.history.select(command.uid);
					const sim = this.sim;
					const owns = command.slot == null ? this.history.selected === command.uid : this.panels.slots[command.slot] === command.uid;
					if (command.type === 'deviceConfig') {
						if (!owns || !command.uid || this.disposed || this.sim || this.runState !== 'idle'
							|| !this.native.board.parts.some(p => p.uid === command.uid) || !await this.native.active()) return;
						return (await this.sourceBindings(this.native)).open(command.uid);
					}
					if (command.type === 'pinGuide') {
						if (!owns || !Number.isInteger(command.slot) || !command.uid
							|| this.disposed)
							return;
						const id = this.native.instrument(command.uid)?.body.id ?? this.native.board.parts.find(p => p.uid === command.uid)?.id;
						if (!id || !await showPinGuide(id))
							tell('请重新选择当前器件查看引脚');
						return;
					}
					if (command.type === 'generator') {
						if (!integrated || !owns || this.inputsBlocked() || !this.native.board.parts.some(
							p => p.uid === command.uid && p.profile === generatorProfile))
							return tell('请确认信号发生器及当前原理图');
						const running = sim?.engine instanceof WireEngine ? sim.engine.peripherals.generators.get(command.uid) : undefined;
						try {
							if (command.trigger === true) {
								if (!running) throw new Error('请先启动仿真，再触发单次脉冲');
								running.trigger();
							}
							else {
								const config = generatorConfig(command.config);
								running?.configure(config);
								this.generators.set(command.uid, config);
							}
							this.sendReadings();
						}
						catch (error) { tell(errorText(error)); }
						return;
					}
					if (command.type === 'firmware') {
						if (!owns || (integrated && !Number.isInteger(command.slot)) || !this.native.board.controllers.some(c => c.part.uid === command.uid)
							|| (!isImageCommand(command.action) && command.action !== 'unload' && command.action !== 'map')) {
							return tell('目标主控已变化，请重新打开器件');
						}
						const run = () => this.execute(command.action, true, command.uid);
						if (typeof command.action !== 'object') return run();
						const previous = this.firmware.images.get(command.uid);
						return withBuildReceipt(command.action, run, () => {
							const bound = this.firmware.images.get(command.uid);
							return !!bound && bound !== previous;
						});
					}
					if (command.type === 'transport') {
						if (('frame' in command || 'project' in command || 'runId' in command)
							&& (command.frame !== this.native.map.frame || command.project !== this.native.map.project
								|| command.runId !== (this.runId ?? null))) return;
						if (['startPrelude', 'pausePrelude', 'resumePrelude', 'stopPrelude'].includes(command.action)) {
							if (owns && Number.isInteger(command.slot) && this.native.board.controllers.some(c => c.part.uid === command.uid))
								await this.runPage(command.action, 'panel');
							return;
						}
						if (integrated && ['debugStart', 'debugStop', 'instruction', 'runToPC'].includes(command.action)) {
							if (!owns || !Number.isInteger(command.slot) || !command.uid)
								return tell('请在当前图页的主控面板中调试');
							try { await this.debugTransport(command.action, command.uid, command.address, command.core); }
							finally { this.sendReadings(); }
							return;
						}
						return;
					}
					const owner = this.panels.slots[command.slot];
					const instrument = this.native.instrument(owner);
					if (integrated && command.type === 'meter' && instrument?.kind === 'scope')
						return void await this.monitor('@meter');
					if (integrated && command.type === 'acquisition' && instrument) {
						try {
							if (!this.native.connected && this.runState === 'idle')
								await this.refreshAnalyzer();
							const device = this.native.instrument(owner);
							if (!device || !device.clips.some(c => c.channel === 'GND') || device.clips.length < 2)
								return tell('请在原理图接好参考地和至少一路信号');
							const recorder = this.history.recorderFor(device);
							recorder.request(command.duration);
						}
						catch (e) { tell(errorText(e)); }
					}
					if (integrated && command.type === 'refreshWiring' && instrument && !this.native.connected) {
						try {
							await this.refreshAnalyzer();
						}
						catch (e) { tell(errorText(e)); }
					}
					if (owns && command.type === 'switch') {
						if (this.inputsBlocked() || !sim?.engine || typeof command.closed !== 'boolean')
							return tell('请先启动仿真再操作开关');
						const sw = contacts(this.native.board).find(p => p.uid === command.uid);
						if (!sw)
							return tell('未找到目标开关');
						this.cancelPowerPick(sw.uid);
						if (sim.closed.has(sw.uid) !== command.closed) {
							try { sim.toggle(sw.uid); }
							catch (error) { return tell(errorText(error)); }
							this.history.record(`${sw.ref} ${command.closed ? '联算闭合' : '联算断开'}`);
							await this.settleZero(sim, !sw.power);
						}
						return;
					}
					if (owns && ['electrical', 'input', 'variation'].includes(command.type)) {
						if (this.inputsBlocked())
							return tell('请等待内核就绪并确认当前接线');
						if (command.type === 'input' && sim?.engine && 'setPower' in sim.engine
							&& sim.board.parts.some(p => p.uid === command.uid && p.power)) {
							try {
								this.cancelPowerPick(command.uid);
								sim.engine.setPower(command.uid, command.name, command.value);
								await this.settleZero(sim);
							}
							catch (e) { tell(errorText(e)); }
							return;
						}
						const result = adjust(command, {
							session: sim,
							board: this.native.board,
							standalone: this.standalone,
							electrical: this.electrical,
							settings: this.settings,
							variations: this.variations,
							record: msg => this.history.record(msg),
						});
						if (!result) {
							if (command.type === 'electrical' && sim?.engine) {
								await this.settleZero(sim);
								return;
							}
							return;
						}
						if (result.kind === 'error')
							return tell(result.message);
						if (result.kind === 'dc') {
							this.electrical = result.electrical;
							if (sim)
								await this.render(sim);
						}
					}
					this.sendReadings();
				});
			}
			if (command === 'stopPrelude' || command === 'stop' || command === 'analysisOff') this.cancelProgress();
			if (command === 'snapshot')
				return this.sendReadings();
			return this.enqueue(() => this.execute(command));
		});
		eda.sch_Event.addPrimitiveEventListener(tag, 'all', () => {
			this.remote.stop();
			if (this.native) {
				this.reviewPending = integrated;
				this.wiringEdited = true;
				this.probe?.reset();
				this.circuitAnalysis?.reset();
				this.bench?.reset();
				if (this.debugOwner) {
					this.enqueue(async () => {
						if (this.debugOwner) await this.stopLocal();
						this.sendReadings();
						tell('图页接线已修改，请重新开始调试');
					});
				}
				if (this.hostActive) {
					this.hostRevision++;
					this.native.ownsOutput = false;
					this.enqueue(async () => {
						await this.halt();
						this.sendReadings();
						tell('图页接线已修改，请核对后重新开始');
					});
				}
			}
		});
	}

	private async syncDirect(view: SchematicPage) {
		const selected = this.history.selected;
		this.history.bind(view.board, view.board, true);
		if (selected)
			this.history.select(selected);
		await this.firmware.restore(view.board, view.map);
		this.prepared = view.board;
		for (const p of view.board.sensors) {
			if (!this.settings.has(p.uid))
				this.settings.set(p.uid, definition(p.profile).inputs.map(i => ({ ...i, value: i.initial })));
		}
		for (const uid of this.settings.keys()) {
			if (!view.board.sensors.some(p => p.uid === uid)) {
				this.settings.delete(uid);
				this.variations.delete(uid);
			}
		}
	}

	async attachLab(view: SchematicPage) {
		if (this.native)
			throw new Error('当前会话不能挂载当前原理图');
		this.native = view;
		await this.syncDirect(view);
		await view.ensure();
		this.panels.slots = [view.board.mcu.uid];
		this.listen();
		this.schedule();
	}

	private async refreshAnalyzer() {
		const view = this.native!;
		const previous = view.sheetVersion;
		this.wiringEdited = true;
		await view.rebuild();
		// Live overrides are only valid on the drawing they were applied to.
		// A removed, renumbered or edited R must not block the next boot.
		if (view.sheetVersion !== previous) this.electrical.resistance.clear();
		for (const uid of this.generators.keys()) {
			if (!view.board.parts.some(p => p.uid === uid && p.profile === generatorProfile))
				this.generators.delete(uid);
		}
		await this.syncDirect(view);
		this.history.syncInstruments(view.instruments);
		await this.panels.retireInstruments(view);
		this.prepared = view.board;
		this.wiringEdited = false;
	}

	private announced?: { sim: Simulation; size: number };
	sendReadings() {
		const sim = this.sim;
		const alarms = sim?.engine && 'portAlarms' in sim.engine ? sim.engine.portAlarms : undefined;
		if (!sim) this.announced = undefined;
		else if (alarms?.size && (this.announced?.sim !== sim || this.announced.size < alarms.size)) {
			const start = this.announced?.sim === sim ? this.announced.size : 0;
			this.announced = { sim, size: alarms.size };
			tell(alarms.messages().slice(start, start + 3).join('　'));
		}
		this.panels.publish();
	}

	// Only a deliberate double click can fall back to the read-only guide.
	// A valid page may still have a sensor without bus lines or a loose probe.
	async inspectSelected(uid: string) {
		const view = this.native;
		const editing = !!view && !view.connected && this.runState === 'idle';
		if (editing) {
			const meter = view.instrument(uid);
			if (meter && (meter.clips.length < 2 || !meter.clips.some(pin => pin.channel === 'GND'))
				&& await showPinGuide(meter.body.id))
				return;
			const part = view.board.parts.find(p => p.uid === uid);
			if ((!part && !meter) || part?.power || part && ['NET','LDO','R','C','L','D','NMOS','NPN','BUCK','BOOST','OPAMP','NE555','HIGH'].includes(part.model))
				return (await this.sourceBindings(view)).open(uid);
			if (part) {
				const model = definition(part.profile);
				const open = (role: string) => model.pins.some(p => p.role === role && part.nets[Number(p.number)].startsWith('\0'));
				const bus = this.history.connections?.buses.find(b => b.uid === uid);
				const incomplete = bus ? busAdapter(part.profile).lines.some(role => !bus.lines.some(pin => pin.role === role))
					: model.bus.kind === 'uart' ? open('RX') && open('TX')
						: part.profile === generatorProfile && (open('OUT') || open('GND'));
				if (incomplete && await showPinGuide(part.id))
					return;
			}
		}
		this.history.select(uid);
		return this.monitor(uid, editing);
	}

	async monitor(uid = this.history.selected, refreshed = false) {
		try {
			if (integrated && this.native && !this.hostActive && this.runState === 'idle'
				&& this.native.board.controllers.some(c => c.part.uid === uid) && !await this.native.active(true)) {
				return;
			}
			if (!refreshed && this.native && this.native.instrument(uid) && !this.native.connected && this.runState === 'idle')
				await this.refreshAnalyzer();
			return await this.panels.show(uid);
		}
		catch (error) {
			tell(`窗口未打开 · ${errorText(error)}`);
		}
	}

	private inputsBlocked() {
		return this.disposed || this.wiringEdited
			|| (this.hostActive && !this.sim);
	}

	private async clock() {
		try {
			if (await openClock())
				return this.sendReadings();
		}
		catch { /* The main panel retains the same controls. */ }
		tell('请从「Prelude」菜单重开联算控制条');
	}

	listen() {
		// Read the selection at the event, before another click or a slow
		// firmware step can replace it. Never toggle again from a timer.
		eda.sch_Event.addMouseEventListener(mouse, integrated ? 'all' : 'selected' as ESCH_MouseEventType, (event) => {
			const view = this.native;
			const sim = this.sim;
			if (!view)
				return;
			if (integrated) {
				if (event === 'clearSelected')
					return;
			}
			const time = Date.now();
			const selection = selected();
			return this.enqueue(async () => {
				const ids = await selection;
				if (view !== this.native || sim !== this.sim || ids.length !== 1)
					return;
				const doubleClick = () => {
					const last = this.lastPick;
					if (last?.id === ids[0] && time - last.time <= 600) {
						this.lastPick = undefined;
						return true;
					}
					this.lastPick = { id: ids[0], time };
					return false;
				};
				// During repeat placement Pro can expose the next cursor preview
				// with the same designator. Inspect only on an intentional second
				// click. Start and preflight still validate the entire drawing.
				const editing = integrated && !view.connected && this.runState === 'idle';
				if (editing && !doubleClick())
					return;
				if (editing) {
					// Library placement and wiring edits can miss primitive events.
					if (!await view.active()) return;
					try {
						await this.refreshAnalyzer();
					}
					catch (e) {
						if (!await view.active()) return;
						const data = await readSourceSimulation(view.schematic);
						const uid = data.flagIds.get(ids[0]) ?? data.raw.symbols.find(p => p.id === ids[0])?.uid;
						if (uid && (data.flagIds.has(ids[0]) || !await showPinGuide(ids[0])))
							return (await this.sourceBindings(view)).open(uid);
						if (uid || await showPinGuide(ids[0])) return;
						return tell(errorText(e));
					}
				}
				let primitive = ids[0];
				if (editing && !view.bindingFor(primitive) && !view.instruments.some(item => item.body.id === primitive)) {
					const attr = await eda.sch_PrimitiveAttribute.get?.(primitive);
					if (attr && ['Designator', 'Value', 'Name'].includes(attr.getState_Key()))
						primitive = attr.getState_ParentPrimitiveId();
				}
				const part = view.partFor(primitive);
				if (editing && !part) {
					const uid = view.bindingFor(primitive);
					if (uid) return (await this.sourceBindings(view)).open(uid);
				}
				let sw = view.switchFor(ids[0]);
				if (!part && sim?.engine && view.connected)
					sw = await view.switchForDesignator(ids[0]);
				if (!part && !sw && integrated && !view.connected && this.runState === 'idle' && !view.instruments.some(item => item.body.id === primitive)) {
					// Host library placement may not generate a primitive event.
					const items = await eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType, false);
					const item = items.find(p => p.getState_PrimitiveId() === primitive);
					if (item && (isAnalyzer(item) || isScope(item)) && await view.active()) {
						try {
							await this.refreshAnalyzer();
						}
						catch (e) { return tell(errorText(e)); }
					}
				}
				const uid = view.instruments.find(item => item.body.id === primitive)?.uid ?? part?.uid ?? sw?.uid;
				if (!uid || !await view.active())
					return;
				if (sw && view.connected) {
					if (sim?.engine) {
						eda.sch_SelectControl.clearSelected();
						const target = sw;
						const toggle = async () => {
							if (sim !== this.sim || view !== this.native || !view.connected || this.inputsBlocked() || !await view.active()) return;
							try { sim.toggle(target.uid); }
							catch (error) { tell(errorText(error)); return; }
							this.history.record(target.ref + (sim.closed.has(target.uid) ? ' 联算闭合' : ' 联算断开'));
							await this.settleZero(sim, !target.power);
						};
						if (!target.power) return toggle();
						// A double click must not create a brief loss of power.
						const inspect = this.pendingPower.has(target.uid);
						this.cancelPowerPick(target.uid);
						if (inspect) { await this.inspectSelected(target.uid); return; }
						const timer = setTimeout(() => {
							void this.enqueue(async () => {
								if (this.pendingPower.get(target.uid) !== timer) return;
								this.pendingPower.delete(target.uid);
								await toggle();
							});
						}, 500);
						this.pendingPower.set(target.uid, timer);
					}
					return;
				}
				// Keep stopped parts selected for native editing. During simulation
				// release the selection so the host can deliver the next gesture.
				if (view.connected)
					eda.sch_SelectControl.clearSelected();
				if (!editing && !doubleClick())
					return;
				await this.inspectSelected(uid);
			});
		});
	}

	private assertRunId(expectedRunId?: string, allowIdle = false) {
		if (!expectedRunId)
			return;
		if (!this.runId) {
			if (allowIdle && this.lastRunId === expectedRunId)
				return;
			throw Object.assign(new Error('当前没有活动运行，运行编号已失效'), { code: 'run_mismatch' });
		}
		if (this.runId !== expectedRunId)
			throw Object.assign(new Error('运行编号不匹配，拒绝操作旧运行'), { code: 'run_mismatch' });
	}

	private recordAction(origin: Origin, method: string, status: ActionReceipt['status'], message?: string, code?: string) {
		this.lastAction = {
			actionId: `${origin}-${method}-${Date.now().toString(36)}`,
			origin,
			method,
			status,
			runId: this.runId,
			state: this.runState,
			sampleSeq: this.sampleSeq,
			hostState: 'detached',
			solverState: this.fault ? 'fault' : !this.sim ? 'idle' : this.paused ? 'paused' : 'running',
			...(code ? { code } : {}),
			...(message ? { message } : {}),
			at: new Date().toISOString(),
		};
	}

	async startRun(origin: Origin, options: { paused?: boolean } = {}) {
		const view = this.native;
		if (!view)
			throw new Error('请先打开普通原理图');
		if (this.runState === 'running' || this.runState === 'paused') {
			return {
				idempotent: true,
				runId: this.runId,
				state: this.runState,
				sampleSeq: this.sampleSeq,
				control: this.runControl ?? origin,
				paused: this.paused,
				startedAt: this.history.run?.startedAt,
				sheetVersion: view.sheetVersion || undefined,
			};
		}
		if (this.runState === 'starting') {
			return {
				pending: true,
				runId: this.runId,
				state: 'starting',
				sampleSeq: this.sampleSeq,
			};
		}
		const generation = ++this.startGeneration;
		const id = `run-${++runSeq}-${Date.now().toString(36)}`;
		this.runId = id;
		this.runControl = origin;
		this.runState = 'starting';
		this.sampleSeq = 0;
		this.fault = undefined;
		this.recordAction(origin, 'start', 'pending');
		try {
			await this.startCircuit(view, ++this.hostRevision, generation, !!options.paused);
			if (this.startGeneration !== generation || !this.sim) {
				this.recordAction(origin, 'start', 'rejected', '启动已被停止请求取消');
				throw new Error('启动已被停止请求取消');
			}
			this.recordAction(origin, 'start', 'completed');
			return this.resultRun();
		}
		catch (error) {
			if (this.startGeneration === generation) {
				const message = error instanceof Error ? error.message : String(error);
				this.fault = { message, hostState: 'detached', solverState: 'fault', at: new Date().toISOString() };
				this.recordAction(origin, 'start', 'rejected', message);
			}
			throw error;
		}
		finally {
			this.schedule();
			this.sendReadings();
		}
	}

	async pauseRun(origin: Origin, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		if (this.runState === 'idle' || !this.sim)
			throw new Error('当前没有运行中的仿真');
		if (this.runState === 'paused')
			return this.resultRun();
		await this.setPaused(true);
		this.recordAction(origin, 'pause', 'completed');
		this.schedule();
		this.sendReadings();
		return this.resultRun();
	}

	async resumeRun(origin: Origin, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		if (this.runState === 'idle' || !this.sim)
			throw new Error('当前没有运行中的仿真');
		if (this.runState === 'running')
			return this.resultRun();
		await this.setPaused(false);
		this.recordAction(origin, 'resume', 'completed');
		this.schedule();
		this.sendReadings();
		return this.resultRun();
	}

	async stopRun(origin: Origin, expectedRunId?: string) {
		if (expectedRunId) {
			if (this.runId && this.runId !== expectedRunId)
				throw Object.assign(new Error('运行编号不匹配，拒绝停止其他运行'), { code: 'run_mismatch' });
			if (!this.runId) {
				if (this.lastRunId === expectedRunId)
					return { stopped: true, alreadyStopped: true, runId: expectedRunId, state: 'idle', hostActive: false };
				throw Object.assign(new Error('运行编号不匹配，拒绝停止未知运行'), { code: 'run_mismatch' });
			}
		}
		this.startGeneration++;
		const previousRunId = this.runId ?? this.lastRunId ?? null;
		if (this.runState === 'idle' && !this.hostActive && !this.sim) {
			this.recordAction(origin, 'stop', 'completed');
			return { stopped: true, alreadyStopped: true, runId: previousRunId, state: 'idle', hostActive: false };
		}
		this.runState = 'stopping';
		try {
			await this.halt();
		}
		finally {
			this.prepared = this.native?.board;
			this.schedule();
		}
		this.recordAction(origin, 'stop', 'completed');
		this.sendReadings();
		return { stopped: true, runId: previousRunId, state: this.runState, hostActive: false };
	}

	async advanceRun(us: number, expectedRunId?: string, valid?: () => boolean) {
		this.assertRunId(expectedRunId);
		const sim = this.sim;
		const view = this.native;
		if (!sim?.engine || !view || this.runState !== 'paused')
			throw new Error('仅允许在已暂停的统一运行中推进时间');
		if (this.advancing)
			throw new Error('当前正在推进仿真时钟');
		if (!Number.isSafeInteger(us) || us < 1 || us > 250000)
			throw new Error('每次推进 1 ～ 250000 整数微秒');
		this.advancing = true;
		const activeRunId = this.runId;
		const generation = this.analysisGeneration;
		const cancelled = () => generation !== this.analysisGeneration || this.disposed || (valid && !valid());
		try {
			const start = sim.cpu.cycles();
			const mhz = sim.cpu.cycles_per_us();
			const end = start + us * mhz;
			let now = start;
			const wasPaused = sim.engine.paused;
			sim.engine.paused = false;
			try {
				let yieldAt = Date.now() + 45;
				while (now < end) {
					if (cancelled()) throw Error('已中止推进，保留当前仿真状态');
					if (Date.now() >= yieldAt) {
						await new Promise<void>(resolve => setTimeout(resolve, 0));
						if (!await view.active() || cancelled()) throw Error('已中止推进，保留当前仿真状态');
						yieldAt = Date.now() + 45;
					}
					if (this.sim !== sim || this.runId !== activeRunId)
						throw new Error('推进期间运行已停止');
					const steps = (end - now) / (sim.engine.stepUs * mhz);
					runInterval(sim, steps, false);
					const next = sim.cpu.cycles();
					if (next <= now || next > end || !Number.isSafeInteger(next))
						throw new Error('仿真时钟未按预期推进');
					now = next;
				}
			}
			finally {
				sim.engine.paused = wasPaused;
			}
			const advancedUs = (now - start) / mhz;
			this.sampleSeq++;
			this.history.sample(sim);
			await view.renderDisplays(sim, true, this.runId, this.sampleSeq);
			this.sendReadings();
			return { ...this.resultRun(), advancedUs };
		}
		finally {
			this.advancing = false;
		}
	}

	async debugRun(uid: string, op: 'inspect' | 'step' | 'runToPC', core = 0, address?: number, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const sim = this.sim;
		const view = this.native;
		if (!sim || !view || this.runState !== 'paused')
			throw new Error('仅允许在已暂停的统一运行中调试');
		const engine = sim.engine;
		const cpu = sim.processors?.find(p => p.binding.part.uid === uid)?.cpu;
		const debug = cpu?.debug;
		if (!cpu || !debug || !(engine instanceof WireEngine))
			throw new Error('请指定已加载调试内核的主控 UID');
		if (!['inspect', 'step', 'runToPC'].includes(op) || (op === 'step' && address !== undefined))
			throw new Error('无效的调试操作或参数');
		if (op === 'runToPC' && (!debug.pc || typeof address !== 'number' || !Number.isSafeInteger(address)
			|| address < 0 || address > 0xffffffff || address % (debug.pcAlignment ?? 1)))
			throw new Error('指令地址无效或未对齐');
		const before = inspectCore(debug, core);
		const memory = op === 'inspect' && address !== undefined ? readRam(debug, address, 16) : undefined;
		let progress;
		const start = cpu.cycles();
		if (op !== 'inspect') {
			if (this.advancing)
				throw new Error('当前正在推进仿真时钟');
			this.advancing = true;
			try {
				const target = address === undefined ? undefined : { address, maxSteps: 1000 };
				progress = advanceInstructions(cpu, until => {
					engine.runUntil(sim, until);
					if (cpu.fault) throw Error(cpu.fault);
				}, target, core);
					this.sampleSeq++;
					this.history.sample(sim);
					await view.renderDisplays(sim, true, this.runId, this.sampleSeq);
					this.sendReadings();
			}
			finally {
				this.advancing = false;
			}
		}
		const advancedUs = (cpu.cycles() - start) / cpu.cycles_per_us();
		const snapshot = progress ? inspectCore(debug, core) : before;
		return {
			...this.resultRun(),
			advancedUs,
			debug: {
				uid, coreCount: debug.coreCount ?? 1, pcAlignment: debug.pcAlignment ?? 1, ram: debug.ram,
				...snapshot, clock: inspectClock(cpu, snapshot.registers), memory, progress,
			},
		};
	}

	private async settleZero(sim: Simulation, switched = false) {
		if (sim.engine instanceof WireEngine) {
			const wasPaused = sim.engine.paused;
			const syncVisuals = switched && wasPaused && !sim.board.controllers.length
				? sim.visuals?.pausedSwitch() : undefined;
			sim.engine.paused = false;
			try {
				sim.engine.runInterval(sim, 0, false);
				syncVisuals?.();
			}
			finally {
				sim.engine.paused = wasPaused;
			}
			this.sampleSeq++;
			this.history.sample(sim);
			await this.native?.renderDisplays(sim, true, this.runId, this.sampleSeq);
		}
		this.sendReadings();
	}

	async inputRun(ref: string, name: string, value: number, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const sim = this.sim;
		if (!sim || (this.runState !== 'running' && this.runState !== 'paused'))
			throw new Error('请先启动仿真');
		if (name === 'farads' && sim.engine && 'setCapacitance' in sim.engine) {
			const capacitor = sim.board.parts.find(p => p.ref === ref && p.farads);
			if (!capacitor) throw Error('请选择电容');
			sim.engine.setCapacitance(capacitor.uid, value);
			await this.settleZero(sim);
			return this.resultRun();
		}
		const resistor = sim.board.resistors.find(p => p.ref === ref);
		if (resistor) {
			if (name !== 'ohms')
				throw new Error('电阻仅接受 ohms');
			adjustLoad(sim, resistor.uid, value);
			await this.settleZero(sim);
			return this.resultRun();
		}
		const sw = contacts(sim.board).find(p => p.ref === ref);
		if (sw) {
			this.cancelPowerPick(sw.uid);
			if (sw.power && name !== 'closed' && sim.engine && 'setPower' in sim.engine) {
				sim.engine.setPower(sw.uid, name, value);
				await this.settleZero(sim);
				return this.resultRun();
			}
			if (name !== 'closed' || (value !== 0 && value !== 1))
				throw new Error('开关仅接受 closed = 0 或 1');
			const switched = sim.closed.has(sw.uid) !== Boolean(value);
			if (switched) sim.toggle(sw.uid);
			this.history.record(`${sw.ref} ${value ? '联算闭合' : '联算断开'}`);
			await this.settleZero(sim, switched && !sw.power);
			return this.resultRun();
		}
		const part = sim.board.sensors.find(p => p.ref === ref);
		if (!part)
			throw new Error('找不到对应的可调器件');
		const result = adjust({ type: 'input', uid: part.uid, name, value }, {
			session: sim,
			board: sim.board,
			standalone: this.standalone,
			electrical: this.electrical,
			settings: this.settings,
			variations: this.variations,
			record: msg => this.history.record(msg),
		});
		if (result?.kind !== 'sensor')
			throw new Error(result?.kind === 'error' ? result.message : '未能设置传感器');
		this.sendReadings();
		return this.resultRun();
	}

	captureRun(ref: string, ms: number, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const view = this.native;
		const device = view?.instruments.find(item => item.body.ref === ref);
		if (!this.sim || !device || device.clips.length < 2 || !device.clips.some(c => c.channel === 'GND'))
			throw new Error('请先连接分析仪的参考地和信号线，并启动仿真');
		const recorder = this.history.recorderFor(device);
		recorder.request(ms);
		return { runId: this.runId, sampleSeq: this.sampleSeq, startedAt: this.history.run?.startedAt, ...recorder.status(false) };
	}

	samplesRun(ref: string, startedAt: string, id: number, index: number, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const view = this.native;
		const device = view?.instruments.find(item => item.body.ref === ref);
		if (!this.sim || !device)
			throw new Error('请先连接分析仪并启动仿真');
		const recorder = this.history.recorderFor(device);
		const chunk = startedAt && startedAt === this.history.run?.startedAt && recorder.chunk(id, index);
		if (!chunk)
			throw new Error('采集还未完成、记录已更换或分块编号无效');
		return { ...chunk, runId: this.runId, sampleSeq: this.sampleSeq, startedAt };
	}

	resultRun(memory?: SramRequest, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const sim = this.sim;
		if (!sim)
			throw new Error('当前没有活动运行');
		const view = this.native;
		return {
			runId: this.runId,
			sampleSeq: this.sampleSeq,
			state: this.runState,
			mode: 'unified' as const,
			clock: 'unified' as const,
			control: this.runControl ?? 'prelude',
			paused: this.paused,
			startedAt: this.history.run?.startedAt,
			sheetVersion: view?.sheetVersion || undefined,
			nativeErc: 'not-run' as const,
			...observations(sim),
			...(memory && { memory: sramReading(sim, memory) }),
			instruments: (view?.instruments ?? []).map(device => ({
				ref: device.body.ref,
				kind: device.kind,
				runId: this.runId,
				startedAt: this.history.run?.startedAt,
				...this.history.recorderFor(device).status(false),
			})),
		};
	}

	// Menu actions run on the page owner's existing serialized queue. Rebuild
	// from live wiring before each boot, and retain Flash when stopping.
	private async runPage(action: RunAction, origin: 'menu' | 'panel' = 'menu') {
		if (this.debugOwner) return tell('请先结束指令调试');
		if (action === 'startPrelude' && this.hostActive) return tell('当前仿真已启动');
		if (action !== 'startPrelude' && !this.hostActive) return tell('当前没有运行中的仿真');
		if ((action === 'pausePrelude' && this.paused) || (action === 'resumePrelude' && !this.paused)) return;
		try {
			if (action === 'startPrelude') {
				try { await this.startRun(origin); }
				catch (error) {
					tell('联算未启动 · ' + errorText(error));
					return;
				}
			}
			else if (action === 'pausePrelude') {
				await this.pauseRun(origin);
			}
			else if (action === 'resumePrelude') {
				await this.resumeRun(origin);
			}
			else if (action === 'stopPrelude') {
				await this.stopRun(origin);
			}
		}
		catch (error) {
			this.recordAction(origin, action, 'rejected', errorText(error));
			tell('控制未完成 · ' + errorText(error));
		}
		finally {
			this.schedule();
			this.sendReadings();
		}
	}

	private async startCircuit(view: SchematicPage, revision: number, gen: number, paused: boolean) {
		if (this.debugOwner)
			await this.stopLocal();
		this.hostActive = true;
		this.runState = 'starting';
		try {
			this.remote.ensureFirmwareReady();
			await view.reset();
			await this.refreshAnalyzer();
			await view.ensure();
			view.connectOutputs(this.runId);
			const first = view.board.analog ? undefined : completeImages(view.board, this.firmware.images);
			this.wiringEdited = false;
			if (revision !== this.hostRevision || gen !== this.startGeneration) {
				await this.halt();
				return;
			}
			view.ownsOutput = true;
			await this.boot(first);
			if (!this.sim?.engine)
				throw new Error('请核对本页主控与固件');
			if (revision !== this.hostRevision || gen !== this.startGeneration) {
				await this.halt();
				return;
			}
			if (paused) {
				this.paused = view.paused = this.sim.engine.paused = true;
				this.runState = 'paused';
				if (this.sim.engine instanceof WireEngine)
					await this.settleZero(this.sim);
			}
			else {
				this.paused = view.paused = this.sim.engine.paused = false;
				this.runState = 'running';
			}
			this.sampleSeq = Math.max(1, this.sampleSeq);
			const open = view.board.omitted;
			if (open?.length) {
				const refs = open.slice(0, 5).map(p => p.ref).join('、');
				const suffix = open.length > 5 ? '等 ' + open.length + ' 项' : '';
				const message = `${refs}${suffix} 按开路处理，未参与联算。请在「器件与引脚映射」核对。`;
				this.history.record(message);
				// A notification failure must not terminate a running circuit.
				try { tell(message); } catch { /* Also visible on the clock. */ }
			}
		}
		catch (error) {
			await this.halt();
			await view.reset();
			this.prepared = view.board;
			this.hostActive = false;
			throw error;
		}
		this.sendReadings();
	}

	private async setPaused(paused: boolean) {
		const view = this.native;
		if (!view || !this.sim?.engine || !this.hostActive || this.paused === paused) return;
		this.paused = view.paused = this.sim.engine.paused = paused;
		this.runState = paused ? 'paused' : 'running';
		if (paused) {
			this.com.disconnect();
			await view.renderDisplays(this.sim, true, this.runId, this.sampleSeq);
		}
		this.history.record(paused ? '联算暂停' : '联算继续');
		this.sendReadings();
	}

	enqueue(action: () => Promise<void>) {
		this.queue = this.queue.then(async () => {
			if (this.disposed)
				return;
			try {
				await action();
			}
			catch (e) {
				if (e instanceof FirmwareStopped && this.sim && this.native) {
					const board = this.sim.board;
					this.history.record('固件运行中断，详见固件日志与串口');
					await this.halt();
					this.prepared = board;
					this.sendReadings();
					tell('固件已停止，请查看固件日志与串口');
					return;
				}
				try {
					await this.dispose();
				}
				catch (cleanup) { tell(`清除图上标记失败 ${errorText(cleanup)}`); }
				info(errorText(e), '未完成仿真');
			}
		});
		return this.queue;
	}

	async halt() {
		this.cancelProgress();
		this.cancelPowerPick();
		this.lastPick = undefined;
		this.hostActive = false;
		if (this.runId) {
			this.lastRunId = this.runId;
			this.runId = undefined;
		}
		this.runState = 'idle';
		this.probe?.reset();
		this.circuitAnalysis?.reset();
		this.runControl = undefined;
		this.debugOwner = undefined;
		this.remote.stop();
		this.prepared = undefined;
		const sim = this.sim;
		this.sim = undefined;
		this.paused = false;
		await releaseAll(
			() => this.bench?.stop(),
			() => this.com.disconnect(),
			() => sim && this.history.finish(sim, this.image?.name ?? ''),
			() => sim?.engine && this.firmware.checkpoint(sim),
			() => sim?.engine && this.mqtt.finish(sim),
			() => sim?.engine?.stop(),
			() => (sim || this.native?.connected) ? this.native?.reset() : undefined,
			() => sim?.cpu.free(),
		);
	}

	async dispose(reason: 'leave-tab' | 'release' = 'release') {
		if (this.disposed)
			return;
		this.disposed = true;
		this.ticker.cancel();
		await releaseAll(
			() => this.control.cancel(),
			() => this.native && eda.sch_Event.removeEventListener(mouse),
			() => this.halt(),
			() => this.com.baud.clear(),
			() => this.mqtt.clear(),
			() => this.firmware.reset(reason === 'leave-tab'),
			() => this.bench?.reset(),
			() => this.mapping?.close(),
			() => this.analysisPanel?.close(),
			() => this.probe?.close(),
			() => this.circuitAnalysis?.close(),
			async () => {
				if (await eda.sys_IFrame.isIFrameAlreadyExist(clockId))
					await eda.sys_IFrame.closeIFrame(clockId);
			},
			() => this.panels.close(),
			() => eda.sch_Event.removeEventListener(tag),
			() => this.onDispose?.(),
		);
	}

	async stillHere(reviewValues = false) {
		return !!this.native && await this.native.active(reviewValues);
	}

	async render(sim: Simulation) {
		this.history.sample(sim);
		await this.native?.renderDisplays(sim, true, this.runId, this.sampleSeq);
	}

	async load(command: ImageCommand, uid?: string) {
		if (!this.native)
			throw new Error('请打开普通原理图');
		if (this.native.connected || (integrated && this.hostActive))
			return tell('请先停止仿真再更换固件');
		try {
			await this.refreshAnalyzer();
		}
		catch (e) {
			if (!(e instanceof EmptyValues))
				throw e;
			this.native.emptyValues = e.refs;
			this.sendReadings();
			return tell(e.message);
		}
		const revision = this.revision;
		const board = this.native.board;
		solve(board, new Set(), 0, 0);
		if (!uid && board.controllers.length > 1)
			return tell('请双击要导入固件的主控');
		const mcu = selectProcessor(board, { uid });
		let image: Image | undefined;
		try {
			image = await imageFor(command, mcu, this.firmware.images.get(mcu.uid));
		}
		catch (e) {
			return info(errorText(e), '无法导入固件');
		}
		if (!image) {
			if (!this.image && !this.prepared)
				await this.dispose();
			return;
		}
		await this.halt();
		if (!(await this.stillHere()) || revision !== this.revision)
			throw new Error('读图期间页面变化，请在原理图重试');
		if (this.native?.board !== board)
			return tell('主控绑定已变化，请重新选择固件');
		try {
			await this.firmware.program(mcu, image);
		}
		catch (e) {
			this.prepared = board;
			this.sendReadings();
			return info(errorText(e), '无法写入仿真 Flash');
		}
		this.history.record(`${mcu.ref} 绑定镜像 · ${image.name}`);
		this.prepared = board;
		this.sendReadings();
		if (integrated && this.native.emptyValues.length)
			return tell(new EmptyValues(this.native.emptyValues).message);
		const missing = board.controllers.filter(c => !this.firmware.images.has(c.part.uid));
		if (missing.length)
			return tell(`${mcu.ref} 已绑定 · 请为 ${missing.map(c => c.part.ref).join('、')} 导入固件`);
		const tip = '使用「Prelude → 运行 → 开始」';
		return tell(`${image.name} 已绑定 · ${image.summary ? image.summary + ' · ' : ''}${tip}`);
	}

	async boot(image: Image | undefined) {
		const view = this.native;
		if (!view?.connected || view.paused || !await view.active())
			return;
		const board = view.board;
		if (!board.analog && (!image || !targets.matches(image, board.mcu)))
			return;
		const config = {
			board,
			image,
			images: this.firmware.images,
			asset,
			electrical: this.electrical,
			inputs: this.settings,
			generators: this.generators,
			variations: this.variations,
			mqtt: this.mqtt.prepare(board),
			mqttTransport: (binding?: { bridgeCode?: string }) => binding?.bridgeCode ? edaTcpMqttTransport(binding.bridgeCode) : edaMqttTransport,
			comBaud: this.com.baud,
		};
		const sim = await createTimedRuntime(config);
		const { cpu, engine: solver } = sim;
		try {
			if (view.paused || view !== this.native || !await view.active())
				throw new Error('启动时已切换图页');
			if (integrated) {
				this.history.syncInstruments(view.instruments);
				for (const device of view.instruments)
					attachRecorder(sim, this.history.recorderFor(device), device.clips);
			}
			this.history.start(image?.name ?? '电路瞬态', [], board.analog);
			this.sim = sim;
		}
		catch (e) {
			try { solver?.stop(); }
			finally { cpu.free(); }
			throw e;
		}
		this.prepared = undefined;
		this.paused = false;
		this.history.record(`原理图联算 · ${board.analog ? '纯电路' : targets.get(board.mcu.profile).label} · ${cpu.cycles_per_us()} 刻度/µs`);
		return sim;
	}

	private async stopLocal() {
		await this.halt();
		this.prepared = this.native!.board;
		this.history.record('联算结束 · 保留镜像与日志');
	}

	private async debugTransport(action: 'debugStart' | 'debugStop' | 'instruction' | 'runToPC', uid: string, address?: number, core = 0) {
		const view = this.native!;
		const eligible = () => view.board.controllers.length === 1 && view.board.mcu.uid === uid
			&& debugEnabled(view.board.mcu.profile);
		if (!eligible())
			return tell('指令调试需要单颗支持调试的主控');
		if (action === 'debugStop') {
			if (this.hostActive) return tell('请在 Prelude 菜单停止当前仿真');
			if (this.debugOwner === uid) await this.stopLocal();
			return;
		}
		if (action === 'debugStart') {
			if (this.hostActive) return tell('请先在 Prelude 菜单停止仿真');
			if (!this.image) return tell('请先导入主控固件');
			if (this.debugOwner === uid) await this.stopLocal();
			if (view.connected || this.sim) return tell('请先停止当前仿真');
			try {
				this.remote.ensureFirmwareReady();
				await this.refreshAnalyzer();
				if (!eligible()) throw Error('主控绑定已变化，请核对图页');
				const image = completeImages(view.board, this.firmware.images);
				view.connected = true;
				const sim = await this.boot(image);
				if (!(sim?.engine instanceof WireEngine) || !sim.engine.cpu.debug?.pc)
					throw Error('主控不支持指令调试');
				this.debugOwner = uid;
				this.runId = `run-${++runSeq}-${Date.now().toString(36)}`;
				this.runState = 'paused';
				this.runControl = 'panel';
				this.sampleSeq = 1;
				this.fault = undefined;
				this.paused = view.paused = sim.engine.paused = true;
				sim.engine.runUntil(sim, 0);
				this.recordAction('panel', 'debugStart', 'completed');
				this.history.record('已停在复位入口 · 0 µs');
			}
			catch (error) {
				if (this.sim) await this.stopLocal();
				else await view.reset();
				this.prepared = view.board;
				tell('调试未启动 · ' + errorText(error));
			}
			return;
		}
		const sim = this.sim;
		if (!this.paused || !view.paused || !view.connected || !(sim?.engine instanceof WireEngine)
			|| (!this.hostActive && this.debugOwner !== uid))
			return tell('请先启动调试或在 Prelude 菜单暂停仿真');
		const debug = sim.engine.cpu.debug;
		if (!debug || !Number.isSafeInteger(core) || core < 0 || core >= (debug.coreCount ?? 1))
			return tell('无效的处理器核编号');
		if (action === 'runToPC' && (typeof address !== 'number' || !Number.isSafeInteger(address) || address < 0 || address > 0xffffffff || address % (debug.pcAlignment ?? 1)))
			return tell('指令地址无效或未对齐');
		try {
			const goal = action === 'runToPC' ? address : undefined;
			const step = sim.engine.debugAdvance(sim, false, goal, core);
			if (step.steps) {
				this.sampleSeq++;
				this.ticker.progress();
				this.history.sample(sim);
				await view.renderDisplays(sim, true, this.runId, this.sampleSeq);
			}
			if (goal !== undefined && !step.reached) tell('已达 1000 步上限，未到达目标地址');
			else if (goal === undefined && !step.executed) tell('已推进至下一个时钟边界，本步未执行指令');
		}
		catch (error) {
			await this.stopLocal();
			tell('调试已停止 · ' + errorText(error));
		}
	}

	request(q: Request) {
		this.interrupt(q);
		return this.enqueue(() => respond(q, () => this.runCommand(q), REPLY_TOPIC_V2,
			// A status response already contains its page-scoped receipt.
			q.method === 'status' ? undefined : () => this.lastAction));
	}

	async runCommand(q: Request) {
		try {
			return await this.remote.execute(q);
		}
		finally {
			if (['input', 'start', 'pause', 'resume', 'advance', 'page_debug', 'stop'].includes(q.method))
				this.sendReadings();
		}
	}

	private async sourceBindings(view: SchematicPage) {
		const source = view.schematic!;
		const { raw, scope, confirmed, sheetVersion } = await readSourceSimulation(source);
		const active = async () => !this.disposed && !this.sim
			&& view === this.native && await view.active()
			&& (await readSourceSimulation(source)).sheetVersion === sheetVersion;
		await this.mapping?.close();
		return this.mapping = new BindingPanel(raw, scope, async () => {
			this.remote.ensureFirmwareReady();
			await this.refreshAnalyzer();
			this.sendReadings();
		}, active, confirmed, true);
	}

	async execute(command: Command | ImageCommand, interactive = true, uid?: string) {
		if (integrated && !uid && (isImageCommand(command) || command === 'unload'))
			return tell('请双击要操作的主控');
		if (command === 'stop') {
			await this.dispose();
			return tell('已停止仿真并释放固件');
		}
		if (!(await this.stillHere())) {
			await this.dispose('leave-tab');
			return tell('已离开原图，旧会话已释放。请在当前页重新启动。');
		}
		if (command === 'quickProbe') {
			const { QuickProbe } = await import('./quick-probe.ts');
			this.probe ??= new QuickProbe(() => this.readingContext(), bubble => {
				const view = this.native;
				if (!view || (!bubble && !view.probeBubble)) return;
				view.probeBubble = bubble;
				this.repaintPaused(view);
			});
			return this.probe.open();
		}
		if (command === 'laws' || command === 'voltage' || command === 'current' || command === 'power') {
			const { CircuitAnalysis } = await import('./circuit-analysis.ts');
			this.circuitAnalysis ??= new CircuitAnalysis(() => this.readingContext(), layer => {
				const view = this.native;
				if (!view || view.lawLayer?.key === layer?.key) return;
				view.lawLayer = layer;
				this.repaintPaused(view);
			});
			return this.circuitAnalysis.open(command);
		}
		if (typeof command === 'string' && command.startsWith('analysis')) return this.openAnalysis(command);
		if (command === 'toggleCurrent' || command === 'toggleVoltageLabels' || command === 'toggleCurrentLabels') {
			if (command === 'toggleCurrent') await toggleCurrent();
			else await toggleLabels(command);
			if (this.sim) await this.native?.renderDisplays(this.sim, true, this.runId, this.sampleSeq);
			return this.sendReadings();
		}
		if (command === 'startPrelude' || command === 'pausePrelude' || command === 'resumePrelude' || command === 'stopPrelude') {
			if (!this.native) return tell('请先应用当前图页的器件绑定');
			return this.runPage(command);
		}
		if (command === 'map' && this.native?.schematic) {
			const panel = await this.sourceBindings(this.native);
			return panel.open(uid);
		}
		if ((command === 'trace' || command === 'inspect') && this.native) {
			if (this.native.board.analog) return void await this.monitor('@meter');
			if (this.native.board.controllers.length > 1)
				return tell('请双击要查看的主控');
			this.history.select(this.native.board.mcu.uid);
			await this.monitor();
			return;
		}
		if (integrated && this.native && command === 'meter')
			return void await this.monitor('@meter');
		if (command === 'clock')
			return this.clock();
		if (command === 'unload') {
			if (this.native?.connected || this.hostActive)
				return tell('请先停止仿真');
			const board = this.sim?.board ?? this.prepared;
			if (board) {
				if (!uid && board.controllers.length > 1)
					return tell('请双击要卸载固件的主控');
				await this.halt();
				try {
					await this.firmware.program(selectProcessor(board, { uid }));
				}
				catch (e) { await info(errorText(e), '无法清除仿真 Flash'); }
				this.prepared = board;
				this.sendReadings();
			}
			return;
		}
		if (isImageCommand(command))
			return this.load(command, uid);
		const sim = this.sim;
		if (!sim)
			return tell(this.image ? '固件尚未启动，请先开始仿真' : '请先绑定固件');
		if (this.native && !this.native.paused)
			return tell('请先暂停，再单步采样');
		if (command === 'step') {
			if (sim.engine) {
				sim.engine.paused = false;
				try {
					await this.samplePorts(sim, 1);
				}
				finally { sim.engine.paused = true; }
				return this.sendReadings();
			}
			this.paused = true;
			const changed = sim.advance();
			await this.render(sim);
			return tell(changed ? '已停在下一次 GPIO 变化' : '本步未采到 GPIO 输出变化');
		}
	}

	private async samplePorts(sim: Simulation, count: number) {
		const view = this.native!;
		const before = sim.cpu.cycles();
		runInterval(sim, count, false);
		if (sim.cpu.cycles() > before) {
			this.sampleSeq++;
			this.ticker.progress();
		}
		this.history.sample(sim);
		await view.renderDisplays(sim, this.paused, this.runId, this.sampleSeq);
	}

	async tick() {
		if (this.native) {
			const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
			if (!doc || doc.documentType !== 1) return this.dispose('leave-tab');
		}
		const review = this.reviewPending && !this.hostActive && !this.sim && this.runState === 'idle';
		if (review)
			this.reviewPending = false;
		if (!(await this.stillHere(review)))
			return this.dispose('leave-tab');
		if (review)
			this.sendReadings();
		const sim = this.sim;
		if (!sim && !this.prepared)
			return;
		if (!sim)
			return;
		if (this.native?.paused)
			return;
		if (sim.engine) {
			if (!this.paused && this.native?.connected && (!this.hostActive || this.native.ownsOutput))
				await this.samplePorts(sim, 256);
			return;
		}
		if (!this.paused && Date.now() >= this.holdUntil) {
			if (sim.advance())
				this.holdUntil = Date.now() + 350;
		}
		await this.render(sim);
	}

	schedule() {
		if (this.disposed)
			return;
		this.ticker.update(this.sim?.engine && !this.paused ? 20 : this.sim && !this.paused ? 90 : 600);
	}
}
