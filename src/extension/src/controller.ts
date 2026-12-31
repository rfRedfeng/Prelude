import type { ActionReceipt, Origin, Request, RunState } from './automation.ts';
import type { Board } from './board.ts';
import type { Input, Variation } from './environment.ts';
import type { ImageCommand } from './firmware-files.ts';
import type { Image } from './firmware.ts';
import type { NativePage } from './native.ts';
import type { Plan } from './port-engine.ts';
import type { Simulation } from './session.ts';
import { adjust, adjustLoad } from './adjustments.ts';
import { advanceInstructions, inspectClock, inspectCore, readRam } from '../../core/runtime/debug.ts';
import type { GeneratorConfig } from '../../core/devices/signal-generator.ts';
import { generatorConfig, generatorProfile } from '../../core/devices/signal-generator.ts';
import { isAnalyzer } from './analyzer-device.ts';
import { respond, REPLY_TOPIC_V2 } from './automation.ts';
import { bindingState } from './bindings.ts';
import { BindingPanel } from './binding-panel.ts';
import { defaults, solve } from './circuit.ts';
import { ComPanel } from './com-panel.ts';
import { debugEnabled } from './debug.ts';
import { Draft } from './draft.ts';
import { EditorTicker } from './editor-ticker.ts';
import { integrated, topic } from './engine-profile.ts';
import { syncPlaybackMenu } from './playback-menu.ts';
import { NativePlayback, nativePlaybackAvailable, publishPlayback } from './engine-router.ts';
import { FlashUnavailable } from './flash-store.ts';
import { completeImages, FirmwareBank, localFlash, selectProcessor } from './firmware-bank.ts';
import { asset, imageFor, isImageCommand } from './firmware-files.ts';
import { withBuildReceipt } from './firmware-import.ts';
import { FirmwareStopped } from './firmware-log.ts';
import { targets } from './firmware.ts';
import { createLegacyRuntime } from './legacy-runtime.ts';
import { clockId, openClock } from './monitor.ts';
import { MqttPanel } from './mqtt-panel.ts';
import { edaMqttTransport, edaTcpMqttTransport } from './mqtt/transport.ts';
import { applyBindings, captureSource, transferPage } from './native.ts';
import { Observation } from './observation.ts';
import { rememberPair } from './paired-resume.ts';
import { PanelChannel } from './panel-channel.ts';
import { showPinGuide } from './pin-guide.ts';
import { runInterval } from './port-session.ts';
import { busAdapter, definition } from './registry.ts';
import { isScope } from './scope-device.ts';
import { RemoteCoordinator } from './remote.ts';
import { readPage } from './sheet.ts';
import type { SramRequest } from './readings.ts';
import { observations, sramReading } from './readings.ts';
import { meterPins, WireEngine } from './signals/engine.ts';
import { EmptyValues } from './simulation-values.ts';
import { standalonePlan } from './standalone.ts';
import { attachRecorder, createTimedRuntime } from './timed-runtime.ts';

export const tag = 'prelude-page-v1';
const pageSimulation = true;
const engine = `${tag}-engine`;
const mouse = `${tag}-mouse`;
const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const info = (text: string, title = '嵌入式仿真') => eda.sys_Dialog.showInformationMessage(text, title);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const selected = () => eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
type Page = Awaited<ReturnType<typeof readPage>>;
type RunAction = 'startPrelude' | 'pausePrelude' | 'resumePrelude' | 'stopPrelude';
export type Command = RunAction | 'map' | 'stage' | 'transfer' | 'convert' | Extract<ImageCommand, string> | 'analyzer' | 'meter' | 'step' | 'trace' | 'stop' | 'unload' | 'clock';

// Menu actions may run in separate extension contexts. Only the active page owns
// the clock and image. Serialize rendering, refresh and disposal in that context.
export class Controller {
	page?: Page;
	native?: NativePage;
	private draft?: Draft;
	private mapping?: BindingPanel;
	transferring = false;
	waitingForUpdate = false;
	control: ISYS_MessageBusTask;
	sim?: Simulation;
	prepared?: Board;
	private storage = localFlash();
	private firmware = new FirmwareBank(this.storage, tell);
	private mqtt = new MqttPanel();
	private com = new ComPanel();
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
	private settings = new Map<string, Input[]>();
	private generators = new Map<string, GeneratorConfig>();
	private variations = new Map<string, Variation>();
	history = new Observation();
	private remote: RemoteCoordinator = new RemoteCoordinator(this.history, () => ({
		page: this.page,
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
		view: this.draft ?? this.native,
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
		busy: this.disposed || this.transferring || this.waitingForUpdate,
		inputs: this.settings,
		generators: this.generators,
		electrical: this.electrical,
		variations: this.variations,
		images: this.firmware.images,
		configure: view => this.bindingPanel(view),
		convert: manual => this.execute(manual ? 'stage' : 'transfer', false),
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
			const frame = this.native?.map.frame ?? this.draft?.frame;
			const prevRunId = this.runId ?? null;
			await this.dispose();
			return { closed: true, frame, stoppedRunId: prevRunId };
		},
		advanceRun: (us, expectedRunId) => this.advanceRun(us, expectedRunId),
		debugRun: (uid, op, core, address, expectedRunId) => this.debugRun(uid, op, core, address, expectedRunId),
		inputRun: (ref, name, value, expectedRunId) => this.inputRun(ref, name, value, expectedRunId),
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
		busy: this.disposed || this.transferring || this.waitingForUpdate,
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
	private runSeq = 0;
	private startGeneration = 0;
	private advancing = false;
	private fault?: { message: string; hostState: string; solverState: string; at: string };
	private lastAction?: ActionReceipt;
	private debugOwner?: string;
	private hostRevision = 0;
	private readonly playback = new NativePlayback();
	private wiringEdited = false;
	private reviewPending = false;

	get standalone() {
		return false;
	}

	constructor(page?: Page) {
		this.page = page;
		this.ticker = new EditorTicker(`${tag}-${page?.uuid ?? 'lab'}`, valid => this.enqueue(async () => {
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
					if (!view || this.disposed || this.transferring || this.waitingForUpdate)
						return;
					if (command.action === 'poll')
						return panel.receive(command, this.panels.slots, view.board, this.sim, false);
					return this.enqueue(async () => {
						if (this.disposed || this.native !== view || !await view.active())
							return;
						panel.receive(command, this.panels.slots, view.board, this.sim, this.wiringEdited || (this.hostActive && !this.sim));
					});
				}
				if (command.type === 'rpc')
					return this.request(command.q);
				if (['storagePage', 'resize', 'poll', 'segment', 'vcd', 'csv', 'export', 'debugMemory', 'watch', 'pinWatch', 'logWindow', 'logResize'].includes(command.type))
					return this.panels.receive(command);
				if (command.type === 'engine') {
					const view = this.native;
					if (!view || view.map.frame !== command.frame || view.map.project !== command.project)
						return;
					if (this.playback.receive(command.kind, command.data)) return;
					if (this.disposed || this.transferring || this.waitingForUpdate) return;
					return this.enqueue(async () => {
						// Check again inside the page queue, including STOP. The active
						// drawing can change while the host is dispatching the event.
						if (view !== this.native || this.waitingForUpdate || this.transferring || !await view.active()) return;
						const kind = command.kind;
						if (this.debugOwner) {
							if (kind === 'SESSION_START') tell('请先结束当前调试，再从顶部启动联算');
							return;
						}
						if (kind === 'SESSION_STATE_QUERY') {
							this.reportPlayback();
							return;
						}
						if (kind === 'SESSION_START') {
							if (this.hostActive || this.runState === 'running' || this.runState === 'paused') {
								if (view.followHost) return;
							}
							else {
								this.runControl = 'eda';
								this.runId = `run-${++this.runSeq}-${Date.now().toString(36)}`;
								this.sampleSeq = 0;
								this.runState = 'starting';
							}
						}
						else if (!this.hostActive && this.runState === 'idle') {
							return;
						}
						else if (kind === 'COMPONENT_UPDATE' && !view.followHost) return;
						await this.integratedEvent(view, kind, command.data, this.hostRevision);
						this.schedule();
					});
				}
				return this.enqueue(async () => {
					if (!this.native || !await this.native.active())
						return;
					if (command.type === 'select')
						this.history.select(command.uid);
					const sim = this.sim;
					const owns = command.slot == null ? this.history.selected === command.uid : this.panels.slots[command.slot] === command.uid;
					if (command.type === 'pinGuide') {
						if (!owns || !Number.isInteger(command.slot) || !command.uid || !this.native.map.direct
							|| this.disposed || this.transferring || this.waitingForUpdate)
							return;
						const id = this.native.instrument(command.uid)?.body.id ?? this.native.board.parts.find(p => p.uid === command.uid)?.id;
						if (!id || !await showPinGuide(id))
							tell('请重新选择当前器件查看引脚');
						return;
					}
					if (command.type === 'generator') {
						if (!integrated || !owns || this.inputsBlocked() || !this.native.board.parts.some(
							p => p.uid === command.uid && p.profile === generatorProfile))
							return tell('请确认信号发生器及当前仿真页');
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
						if (['startPrelude', 'pausePrelude', 'resumePrelude', 'stopPrelude'].includes(command.action)) {
							if (owns && Number.isInteger(command.slot) && this.native.board.controllers.some(c => c.part.uid === command.uid))
								await this.runPage(command.action, 'panel');
							return;
						}
						if (integrated && ['debugStart', 'debugStop', 'instruction', 'runToPC'].includes(command.action)) {
							if (!owns || !Number.isInteger(command.slot) || !command.uid || this.waitingForUpdate || this.transferring)
								return tell('请在当前图页的主控面板中调试');
							try { await this.debugTransport(command.action, command.uid, command.address, command.core); }
							finally { this.sendReadings(); }
							return;
						}
						if (!integrated && this.standalone && command.slot === 0 && owns && command.uid === this.native.board.mcu.uid)
							await this.transport(command.action);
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
								return tell('请在仿真图接好参考地和至少一路信号');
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
					if (!integrated && command.type === 'probe') {
						if (this.panels.slots[command.slot] !== '@analyzer' || this.native.connected)
							return tell('请先停止仿真');
						try {
							await this.native.attach(command.channel, command.io);
							this.prepared = this.native.board;
						}
						catch (e) { tell(errorText(e)); }
					}
					if (owns && command.type === 'switch') {
						if (this.inputsBlocked() || !sim?.engine || typeof command.closed !== 'boolean')
							return tell('请先启动仿真再操作开关');
						const sw = this.native.board.switches.find(p => p.uid === command.uid);
						if (!sw)
							return tell('未找到目标开关');
						if (sim.closed.has(sw.uid) !== command.closed) {
							sim.toggle(sw.uid);
							this.native.syncContact(sw.uid, sim.closed.has(sw.uid));
							this.history.record(`${sw.ref} ${command.closed ? '联算闭合' : '联算断开'}`);
							await this.settleZero(sim);
						}
						return;
					}
					if (owns && ['electrical', 'input', 'variation'].includes(command.type)) {
						if (this.inputsBlocked())
							return tell('请等待内核就绪并确认当前接线');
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
			if (command === 'snapshot')
				return this.sendReadings();
			return this.enqueue(() => this.execute(command));
		});
		eda.sch_Event.addPrimitiveEventListener(tag, 'all', () => {
			if (this.transferring)
				return;
			this.remote.stop();
			if (this.native) {
				if (this.waitingForUpdate)
					return;
				this.reviewPending = integrated;
				if (this.native.map.direct) {
					this.wiringEdited = true;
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
					return;
				}
				if (this.native.instruments.length && !this.native.connected && !this.hostActive) {
					// Moving the instrument and routing its leads are ordinary
					// editor operations. Revalidate the whole graph before use.
					this.wiringEdited = true;
					return;
				}
				this.enqueue(async () => {
					if (this.native && !this.native.connected && !this.hostActive) {
						try {
							await this.refreshAnalyzer();
							if (this.native.instruments.length)
								return this.sendReadings();
						}
						catch (e) {
							// Keep the panel and imported image for correctable Value errors.
							if (e instanceof EmptyValues) {
								this.native.emptyValues = e.refs;
								return this.sendReadings();
							}
							// Other edits invalidate the page until reconversion.
						}
					}
					await this.dispose();
					tell('图页已编辑，请在原图重新转换');
				});
				return;
			}
			this.revision++;
			this.enqueue(async () => {
				await this.halt();
				tell('原图有改动，计算已停止。请更新/转换到仿真以重新读取接线。');
			});
		});
	}

	private async syncDirect(view: NativePage) {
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

	async attachLab(view: NativePage) {
		if (this.native || this.page)
			throw new Error('当前会话不能挂载已保存的仿真图');
		this.native = view;
		if (view.map.direct) {
			await this.syncDirect(view);
		}
		else {
			this.history.bind(view.source, view.board);
			await this.firmware.restore(view.board, view.map);
			this.prepared = view.board;
			for (const p of view.board.sensors)
				this.settings.set(p.uid, definition(p.profile).inputs.map(i => ({ ...i, value: i.initial })));
		}
		await view.ensure();
		this.panels.slots = [view.board.mcu.uid];
		this.listen();
		this.schedule();
	}

	private async refreshAnalyzer() {
		const view = this.native!;
		this.wiringEdited = true;
		await view.rebuild();
		if (view.map.direct)
			await this.syncDirect(view);
		this.history.syncInstruments(view.instruments);
		await this.panels.retireInstruments(view);
		this.prepared = view.board;
		this.wiringEdited = false;
	}

	sendReadings() {
		this.panels.publish();
	}

	// Only a deliberate double click can fall back to the read-only guide.
	// A valid page may still have a sensor without bus lines or a loose probe.
	async inspectSelected(uid: string) {
		const view = this.native;
		const editing = !!view?.map.direct && !view.connected && this.runState === 'idle';
		if (editing) {
			const meter = view.instrument(uid);
			if (meter && (meter.clips.length < 2 || !meter.clips.some(pin => pin.channel === 'GND'))
				&& await showPinGuide(meter.body.id))
				return;
			const part = view.board.parts.find(p => p.uid === uid);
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
		return this.disposed || this.transferring || this.waitingForUpdate || this.wiringEdited
			|| (this.hostActive && !this.sim);
	}

	private async clock() {
		if (integrated)
			return;
		try {
			if (await openClock())
				return this.sendReadings();
		}
		catch { /* The main panel retains the same controls. */ }
		tell('请从「嵌入式仿真」菜单重开联算控制条');
	}

	listen() {
		// Read the selection at the event, before another click or a slow
		// firmware step can replace it. Never toggle again from a timer.
		eda.sch_Event.addMouseEventListener(mouse, integrated ? 'all' : 'selected' as ESCH_MouseEventType, (event) => {
			const view = this.native;
			const sim = this.sim;
			if (!view || this.transferring || this.waitingForUpdate)
				return;
			if (integrated) {
				view.selectionUpdated();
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
				if (view.map.direct && editing) {
					// Library placement and wiring edits can miss primitive events.
					if (!await view.active()) return;
					try {
						await this.refreshAnalyzer();
					}
					catch (e) {
						if (await view.active() && await showPinGuide(ids[0])) return;
						return tell(errorText(e));
					}
				}
				let primitive = ids[0];
				if (editing && !view.partFor(primitive) && !view.instruments.some(item => item.body.id === primitive)) {
					const attr = await eda.sch_PrimitiveAttribute.get?.(primitive);
					if (attr && ['Designator', 'Value', 'Name'].includes(attr.getState_Key()))
						primitive = attr.getState_ParentPrimitiveId();
				}
				const part = view.partFor(primitive);
				let sw = view.switchFor(ids[0]);
				if (!part && sim?.engine && view.connected && !view.followHost)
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
					// A native gesture can produce BOTH Checked and selected.
					// Only a session without a host accepts the selection.
					if (sim?.engine && !view.followHost) {
						eda.sch_SelectControl.clearSelected();
						sim.toggle(sw.uid);
						view.syncContact(sw.uid, sim.closed.has(sw.uid));
						this.history.record(sw.ref + (sim.closed.has(sw.uid) ? ' 联算闭合' : ' 联算断开'));
						await this.settleZero(sim);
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

	private reportPlayback() {
		return publishPlayback(!this.hostActive ? 'STOPPED' : this.paused ? 'PAUSED' : 'RUNNING');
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
			hostState: this.native?.followHost ? (this.paused ? 'paused' : 'running') : 'detached',
			solverState: this.fault ? 'fault' : !this.sim ? 'idle' : this.paused ? 'paused' : 'running',
			...(code ? { code } : {}),
			...(message ? { message } : {}),
			at: new Date().toISOString(),
		};
	}

	private async connectPlayback(view: NativePage) {
		const sim = this.sim!;
		const active = async () => this.native === view && await view.active();
		const data = await this.playback.request('SESSION_START', active);
		try {
			if (typeof data.netlist !== 'string' || !data.netlist) throw Error('未收到原生仿真网表');
			await view.attachHostNetlist(data.netlist);
			for (const entry of view.contacts.values()) {
				if (entry.closed !== sim.closed.has(entry.uid)) sim.toggle(entry.uid);
			}
			if (sim.engine instanceof WireEngine && view.forwardMeters)
				sim.engine.setMeters(meterPins(view.board, view.xml, view.resistorOrder, view.measuredNets, view.lights));
			if (this.paused) await this.playback.request('SESSION_PAUSE', active);
			await view.prepareContacts();
			await this.settleZero(sim);
		}
		catch (error) {
			await this.playback.request('SESSION_STOP', active).catch(() => tell('请核对顶部是否已经停机'));
			view.followHost = false;
			throw error;
		}
	}

	async startRun(origin: Origin, options: { paused?: boolean; netlist?: string } = {}) {
		const view = this.native;
		if (!view)
			throw new Error('请先打开已绑定的仿真页');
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
		const id = `run-${++this.runSeq}-${Date.now().toString(36)}`;
		this.runId = id;
		this.runControl = origin;
		this.runState = 'starting';
		this.sampleSeq = 0;
		this.fault = undefined;
		this.recordAction(origin, 'start', 'pending');
		try {
			await this.integratedEvent(view, 'SESSION_START', options.netlist ? { netlist: options.netlist } : {}, ++this.hostRevision, origin !== 'eda', {
				paused: options.paused === true,
				generation,
				throwOnError: true,
			});
			if (this.startGeneration !== generation || !this.sim) {
				this.recordAction(origin, 'start', 'rejected', '启动已被停止请求取消');
				throw new Error('启动已被停止请求取消');
			}
			if (origin !== 'eda' && nativePlaybackAvailable()) {
				try {
					await this.connectPlayback(view);
					if (generation !== this.startGeneration || this.wiringEdited || !this.sim)
						throw Error('启动已取消或接线发生变化');
				}
				catch (error) {
					await this.halt();
					this.prepared = view.board;
					throw error;
				}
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
		if (origin !== 'eda' && this.native?.followHost && nativePlaybackAvailable()) {
			const view = this.native;
			await this.playback.request('SESSION_PAUSE', () => view.active());
		}
		await this.integratedEvent(this.native!, 'SESSION_PAUSE', {}, this.hostRevision, origin !== 'eda');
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
		if (origin !== 'eda' && this.native?.followHost && nativePlaybackAvailable()) {
			const view = this.native;
			await this.playback.request('SESSION_RESUME', () => view.active());
		}
		await this.integratedEvent(this.native!, 'SESSION_RESUME', {}, this.hostRevision, origin !== 'eda');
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
		let stopError: Error | undefined;
		if (origin !== 'eda' && this.native?.followHost && nativePlaybackAvailable()) {
			const view = this.native;
			try { await this.playback.request('SESSION_STOP', () => view.active()); }
			catch (error) { stopError = Error('Prelude 已停止，原生停止未确认 · ' + errorText(error)); }
			view.followHost = false;
		}
		this.runState = 'stopping';
		await this.firmware.checkpoint(this.sim);
		await this.halt();
		if (this.native) {
			await this.native.reset();
			this.prepared = this.native.board;
		}
		this.recordAction(origin, 'stop', stopError ? 'rejected' : 'completed', stopError?.message);
		this.schedule();
		this.sendReadings();
		if (stopError) throw stopError;
		return { stopped: true, runId: previousRunId, state: this.runState, hostActive: false };
	}

	async advanceRun(us: number, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const sim = this.sim;
		const view = this.native;
		if (!sim?.engine || !view || this.runState !== 'paused')
			throw new Error('仅允许在已暂停的统一运行中推进时间');
		if (view.followHost && this.runControl === 'eda')
			throw new Error('当前由宿主时钟驱动且无法同步推进，已拒绝');
		if (this.advancing)
			throw new Error('当前正在推进仿真时钟');
		if (!Number.isSafeInteger(us) || us < 1 || us > 250000)
			throw new Error('每次推进 1 ～ 250000 整数微秒');
		this.advancing = true;
		const activeRunId = this.runId;
		try {
			const start = sim.cpu.cycles();
			const mhz = sim.cpu.cycles_per_us();
			const end = start + us * mhz;
			let now = start;
			const wasPaused = sim.engine.paused;
			sim.engine.paused = false;
			try {
				while (now < end) {
					if (this.sim !== sim || this.runId !== activeRunId)
						throw new Error('推进期间运行已停止');
					const steps = (end - now) / (sim.engine.stepUs * mhz);
					const packet = runInterval(sim, steps, view.forwardMeters);
					if (view.followHost && (view.forwardMeters || sim.cpu.cycles() === end))
						await view.renderOutputs(sim, packet, this.runId, this.sampleSeq + 1);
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
			if (!view.followHost) await view.renderDisplays(sim, true, this.runId, this.sampleSeq);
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
		if (op !== 'inspect' && view.followHost && this.runControl === 'eda')
			throw new Error('当前由宿主时钟驱动且无法同步单步，已拒绝');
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
				if (view.followHost) await this.settleZero(sim);
				else {
					this.sampleSeq++;
					this.history.sample(sim);
					await view.renderDisplays(sim, true, this.runId, this.sampleSeq);
					this.sendReadings();
				}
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

	private async settleZero(sim: Simulation) {
		if (sim.engine instanceof WireEngine) {
			let packet: Record<string, [number, string | number][]> = {};
			const wasPaused = sim.engine.paused;
			sim.engine.paused = false;
			try {
				packet = sim.engine.runInterval(sim, 0, !!this.native?.forwardMeters);
			}
			finally {
				sim.engine.paused = wasPaused;
			}
			this.sampleSeq++;
			this.history.sample(sim);
			await this.native?.renderOutputs(sim, packet, this.runId, this.sampleSeq);
		}
		this.sendReadings();
	}

	async inputRun(ref: string, name: string, value: number, expectedRunId?: string) {
		this.assertRunId(expectedRunId);
		const sim = this.sim;
		if (!sim || (this.runState !== 'running' && this.runState !== 'paused'))
			throw new Error('请先启动仿真');
		const resistor = sim.board.resistors.find(p => p.ref === ref);
		if (resistor) {
			if (name !== 'ohms')
				throw new Error('电阻仅接受 ohms');
			adjustLoad(sim, resistor.uid, value);
			await this.settleZero(sim);
			return this.resultRun();
		}
		const sw = sim.board.switches.find(p => p.ref === ref);
		if (sw) {
			if (name !== 'closed' || (value !== 0 && value !== 1))
				throw new Error('开关仅接受 closed = 0 或 1');
			if (sim.closed.has(sw.uid) !== Boolean(value)) {
				sim.toggle(sw.uid);
				this.native?.syncContact(sw.uid, sim.closed.has(sw.uid));
			}
			this.history.record(`${sw.ref} ${value ? '联算闭合' : '联算断开'}`);
			await this.settleZero(sim);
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
			control: this.runControl ?? (view?.followHost ? 'eda' : 'prelude'),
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
		const view = this.native!;
		if (this.debugOwner) return tell('请先结束指令调试');
		if (action === 'startPrelude' && this.hostActive) return tell('当前仿真已启动');
		if (action !== 'startPrelude' && !this.hostActive) return tell('当前没有运行中的仿真');
		if ((action === 'pausePrelude' && this.paused) || (action === 'resumePrelude' && !this.paused)) return;
		const linked = view.followHost;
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
			if (!nativePlaybackAvailable() && (action !== 'startPrelude' || this.hostActive) && await view.active()) {
				const notified = this.reportPlayback();
				if (linked) tell('已控制 Prelude 联算。请用 EDA 顶部播放键同步控制原生引擎');
				else if (!notified) tell('Prelude 联算状态已更新，无法通知 EDA 顶部，请以主控面板为准');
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

	private async integratedEvent(
		view: NativePage,
		kind: string,
		data: Record<string, unknown>,
		revision: number,
		local = false,
		options?: { paused?: boolean; generation?: number; throwOnError?: boolean },
	) {
		if (kind === 'SESSION_STOP') {
			this.startGeneration++;
			view.followHost = false;
			await this.halt();
			await view.reset();
			this.prepared = view.board;
		}
		else if (kind === 'SESSION_START') {
			if (this.hostActive) {
				if (local || view.followHost || !this.sim?.engine)
					return;
				if (this.wiringEdited) {
					tell('图页接线已变动，无法接入原生通道');
					return;
				}
				if (typeof data.netlist !== 'string' || !data.netlist) {
					tell('未收到仿真网表，未接入原生通道');
					return;
				}
				try {
					await view.attachHostNetlist(data.netlist);
					for (const entry of view.contacts.values())
						entry.closed = this.sim.closed.has(entry.uid);
					if (this.sim.engine instanceof WireEngine && view.forwardMeters)
						this.sim.engine.setMeters(meterPins(view.board, view.xml, view.resistorOrder, view.measuredNets, view.lights));
					if (revision === this.hostRevision)
						await view.prepareContacts();
					await this.settleZero(this.sim);
					this.history.record('已接入原生网表与通道 · 共用当前运行');
				}
				catch (error) {
					tell('原生通道未联动 · ' + errorText(error));
				}
				return;
			}
			if (this.debugOwner)
				await this.stopLocal();
			this.hostActive = true;
			this.runState = 'starting';
			const gen = options?.generation ?? this.startGeneration;
			try {
				this.remote.ensureFirmwareReady();
				if (!this.image && view.board.controllers.length === 1)
					throw new Error('请先绑定主控固件');
				if (!view.map.direct)
					completeImages(view.board, this.firmware.images);
				if (local) {
					await view.reset();
					await this.refreshAnalyzer();
					await view.ensure();
					view.connectOutputs(this.runId);
				}
				else {
					if (typeof data.netlist !== 'string') throw Error('未收到仿真网表');
					await view.start(data.netlist);
					if (view.map.direct) await this.syncDirect(view);
				}
				const first = completeImages(view.board, this.firmware.images);
				this.wiringEdited = false;
				if (revision !== this.hostRevision || gen !== this.startGeneration) {
					await this.halt();
					return;
				}
				view.ownsOutput = true;
				view.followHost = !local;
				view.forwardMeters = !local && view.measuredNets.size > 0;
				await this.boot(first);
				if (!this.sim?.engine)
					throw new Error(view.map.direct ? '请核对本页主控与固件' : '主控绑定已变化，请重新转换');
				if (revision !== this.hostRevision || gen !== this.startGeneration) {
					await this.halt();
					return;
				}
				if (options?.paused) {
					this.paused = view.paused = this.sim.engine.paused = true;
					this.runState = 'paused';
					if (this.sim.engine instanceof WireEngine)
						runInterval(this.sim, 0, false);
				}
				else {
					this.paused = view.paused = this.sim.engine.paused = false;
					this.runState = 'running';
				}
				this.sampleSeq = Math.max(1, this.sampleSeq);
				if (revision === this.hostRevision && view.followHost)
					await view.prepareContacts();
			}
			catch (error) {
				await this.halt();
				await view.reset();
				this.prepared = view.board;
				this.hostActive = false;
				if (options?.throwOnError)
					throw error;
				tell('联算未启动 · ' + errorText(error));
			}
		}
		else if (!this.hostActive || !this.sim?.engine) {
			return;
		}
		else if (kind === 'SESSION_PAUSE' || kind === 'SESSION_RESUME') {
			if (this.paused === (kind === 'SESSION_PAUSE')) return;
			this.paused = view.paused = this.sim.engine.paused = kind === 'SESSION_PAUSE';
			this.runState = this.paused ? 'paused' : 'running';
			if (this.paused) {
				this.com.disconnect();
				// The editor stops its display loop on PAUSE. Flush the last
				// solved lamp sample once after its 30 Hz status throttle.
				if (view.followHost && view.lights.size && this.sim.engine.lightSamples.size) {
					await new Promise<void>(resolve => setTimeout(resolve, 40));
					if (view === this.native && view.ownsOutput && await view.active())
						await view.renderOutputs(this.sim, {}, this.runId, this.sampleSeq);
				}
				else await view.renderDisplays(this.sim, true, this.runId, this.sampleSeq);
			}
			this.history.record(this.paused ? '联算暂停' : '联算继续');
		}
		else if (kind === 'COMPONENT_UPDATE') {
			const uid = view.contact(data, this.sim.closed);
			if (!uid)
				return;
			this.sim.toggle(uid);
			this.history.record(view.board.switches.find(p => p.uid === uid)!.ref + (data.updateValueStr ? ' 触片闭合' : ' 触片断开'));
			view.selectionUpdated();
			if (!this.paused)
				await this.samplePorts(this.sim, 64);
			else
				await this.settleZero(this.sim);
		}
		if (kind !== 'COMPONENT_UPDATE' && this.hostActive && this.sim)
			syncPlaybackMenu(this.paused ? 'PAUSED' : 'RUNNING');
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
		// A wiring change, closed panel session or firmware fault can terminate
		// the solver without stopRun. Only address the still-active owner.
		const view = this.native;
		if (view?.followHost && nativePlaybackAvailable()) {
			try { await this.playback.request('SESSION_STOP', async () => view === this.native && await view.active()); }
			catch { tell('联算已中断，请核对原图页顶部播放栏是否停止'); }
			view.followHost = false;
		}
		if (this.hostActive) syncPlaybackMenu('STOPPED');
		this.hostActive = false;
		if (this.runId) {
			this.lastRunId = this.runId;
			this.runId = undefined;
		}
		this.runState = 'idle';
		this.runControl = undefined;
		this.debugOwner = undefined;
		this.com.disconnect();
		this.remote.stop();
		this.prepared = undefined;
		if (this.native && this.sim && !this.sim.engine && await this.native.active()) {
			try {
				await this.native.render();
			}
			catch { tell('未能恢复全部器件外观，请重新转换'); }
		}
		if (this.sim)
			this.history.finish(this.sim, this.image?.name ?? '');
		if (this.sim?.engine) {
			await this.firmware.checkpoint(this.sim);
			this.mqtt.finish(this.sim);
			this.sim.engine.stop();
			try {
				await this.native?.releaseSelection();
			}
			catch { /* The original tab may already have closed. */ }
			await this.native?.reset();
			this.paused = false;
		}
		if (!this.sim && this.native?.connected) await this.native.reset();
		this.sim?.cpu.free();
		this.sim = undefined;
	}

	async dispose() {
		if (this.disposed)
			return;
		this.disposed = true;
		this.ticker.cancel();
		await this.mapping?.close();
		eda.sch_Event.removeEventListener(tag);
		if (this.native) {
			if (!integrated)
				eda.sch_Event.removeEventListener(engine);
			eda.sch_Event.removeEventListener(mouse);
		}
		try { await this.halt(); }
		finally { this.control.cancel(); }
		this.com.baud.clear();
		this.mqtt.clear();
		this.firmware.reset();
		if (!integrated && this.standalone && await eda.sys_IFrame.isIFrameAlreadyExist(clockId))
			await eda.sys_IFrame.closeIFrame(clockId);
		await this.panels.close();
	}

	async stillHere(reviewValues = false) {
		if (this.draft)
			return this.draft.active();
		if (this.native)
			return this.native.active(reviewValues);
		const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
		return !!this.page && current?.tabId === this.page.tabId && current.uuid === this.page.uuid && current.parentProjectUuid === this.page.parentProjectUuid;
	}

	async render(sim: Simulation) {
		this.history.sample(sim);
		await this.native?.render(sim);
	}

	async load(command: ImageCommand | 'convert', uid?: string) {
		if (!this.native)
			throw new Error('请先完成原图到仿真图的转换');
		if (this.native.connected || (integrated && this.hostActive))
			return tell('请先停止仿真再更换固件');
		if (this.wiringEdited || this.native.map.direct) {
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
		}
		const revision = this.revision;
		const board = this.native.board;
		solve(board, new Set(), 0, 0);
		if (command === 'convert') {
			await this.firmware.restore(board, this.native.map);
			this.prepared = board;
			const refs = board.controllers.filter(c => !this.firmware.images.has(c.part.uid)).map(c => c.part.ref);
			if (refs.length)
				return tell(`已核对 ${board.parts.length} 个器件、${board.wires.length} 组导线。双击主控 ${refs.join('、')}，导入对应固件。`);
			return tell('原图更新完成，已保留匹配的主控固件');
		}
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
			throw new Error('读图期间页面变化，请重新转换');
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
		if (this.standalone) {
			await this.monitor(mcu.uid);
			await this.clock();
		}
		if (integrated && this.native.emptyValues.length)
			return tell(new EmptyValues(this.native.emptyValues).message);
		const missing = board.controllers.filter(c => !this.firmware.images.has(c.part.uid));
		if (missing.length)
			return tell(`${mcu.ref} 已绑定 · 请为 ${missing.map(c => c.part.ref).join('、')} 导入固件`);
		const tip = '使用「Prelude → 运行 → 开始」';
		return tell(`${image.name} 已绑定 · ${image.summary ? image.summary + ' · ' : ''}${tip}`);
	}

	async boot(image: Image, plan?: Plan) {
		const view = this.native;
		if (!view?.connected || view.paused || !await view.active())
			return;
		const wire = integrated && !plan;
		const board = view.board;
		if (!targets.matches(image, board.mcu))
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
			mqtt: wire ? this.mqtt.prepare(board) : undefined,
			mqttTransport: (binding?: { bridgeCode?: string }) => binding?.bridgeCode ? edaTcpMqttTransport(binding.bridgeCode) : edaMqttTransport,
			comBaud: this.com.baud,
			meters: wire && view.forwardMeters ? meterPins(board, view.xml, view.resistorOrder, view.measuredNets, view.lights) : undefined,
		};
		const sim = wire ? await createTimedRuntime(config) : await createLegacyRuntime(config, plan);
		const { cpu, engine: solver } = sim;
		try {
			for (const { uid, closed } of view.contacts.values()) {
				if (closed)
					sim.toggle(uid);
			}
			if (view.paused || view !== this.native || !await view.active())
				throw new Error('启动时已切换图页');
			if (integrated) {
				this.history.syncInstruments(view.instruments);
				for (const device of view.instruments)
					attachRecorder(sim, this.history.recorderFor(device), device.clips);
			}
			this.history.start(image.name, [...view.taps.map(t => t.io), ...(solver ? view.measured : [])]);
			this.sim = sim;
		}
		catch (e) {
			solver?.stop();
			cpu.free();
			throw e;
		}
		this.prepared = undefined;
		this.paused = false;
		if (solver) {
			const mode = view.forwardMeters ? '图上联算 · 原生仪器' : view.followHost && view.lights.size ? '图上联算 · 原生触片和灯体' : view.followHost ? '图上联算 · 跟随 EDA 启停' : '图上联算 · Prelude';
			this.history.record(solver instanceof WireEngine
				? `${mode} · ${targets.get(board.mcu.profile).label} 按线路电压采样 · 仿真时间基准 ${cpu.cycles_per_us()} 刻度/µs`
				: `${mode} · SimulIDE 与 C3 共用 ${solver.stepUs} µs 步长 · I²C 按事务处理`);
			return sim;
		}
		this.sim.advance();
		await this.render(this.sim);
		this.holdUntil = Date.now() + 350;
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
				// This panel owns a paused instance, never the editor's output
				// channels. Only SESSION_START can provide native channel IDs.
				view.connected = true;
				const sim = await this.boot(image);
				if (!(sim?.engine instanceof WireEngine) || !sim.engine.cpu.debug?.pc)
					throw Error('主控不支持指令调试');
				this.debugOwner = uid;
				this.runId = `run-${++this.runSeq}-${Date.now().toString(36)}`;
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
			const step = sim.engine.debugAdvance(sim, view.forwardMeters, goal, core);
			if (step.steps) {
				this.sampleSeq++;
				this.ticker.progress();
				this.history.sample(sim);
				await view.renderOutputs(sim, step.packet, this.runId, this.sampleSeq);
			}
			if (goal !== undefined && !step.reached) tell('已达 1000 步上限，未到达目标地址');
			else if (goal === undefined && !step.executed) tell('已推进至下一个时钟边界，本步未执行指令');
		}
		catch (error) {
			await this.stopLocal();
			tell('调试已停止 · ' + errorText(error));
		}
	}

	private async transport(action: string) {
		const view = this.native!;
		if (this.hostActive && (!view.ownsOutput || action === 'stop'))
			return tell('请先在 Prelude 菜单停止官方电路');
		if (action === 'play' && !this.sim && (!view.connected || view.ownsOutput) && this.image) {
			await view.rebuild();
			if (this.hostActive && !view.ownsOutput)
				return;
			const plan = standalonePlan(view.board);
			if (this.image.uid !== view.board.mcu.uid)
				throw new Error('固件绑定的主控已变化');
			view.connected = true;
			await this.boot(this.image, plan);
			if (!this.sim)
				throw new Error('联算启动时已离开仿真页');
		}
		else if (this.sim?.engine) {
			if (action === 'stop') {
				await this.stopLocal();
			}
			else if (action === 'pause' || action === 'resume') {
				const pause = action === 'pause';
				if (pause !== this.paused) {
					this.paused = view.paused = this.sim.engine.paused = pause;
					this.history.record(pause ? '联算暂停' : '联算继续');
				}
			}
		}
		this.sendReadings();
	}

	private async accept(transferred: NativePage) {
		const first = !this.native;
		this.draft = undefined;
		if (integrated)
			await transferred.spaceSwitchLabels();
		this.com.baud.clear();
		this.mqtt.clear();
		this.native = transferred;
		this.wiringEdited = false;
		this.reviewPending = false;
		this.history.bind(this.native.source, this.native.board);
		this.hostActive = false;
		this.electrical = defaults();
		if (first && this.native.board.controllers.length === 1)
			this.panels.slots = [this.native.board.mcu.uid];
		this.lastPick = undefined;
		const previous = this.settings;
		this.settings = new Map();
		for (const part of this.native.board.sensors)
			this.settings.set(part.uid, previous.get(part.uid) ?? definition(part.profile).inputs.map(i => ({ ...i, value: i.initial })));
		for (const uid of this.variations.keys()) {
			if (!this.settings.has(uid))
				this.variations.delete(uid);
		}
		if (first)
			this.listen();
		this.waitingForUpdate = false;
		await this.native.render();
		if (this.storage && transferred.raw) {
			try {
				await rememberPair(transferred, this.storage);
			}
			catch (error) {
				if (!(error instanceof FlashUnavailable))
					tell('无法在本机保存配对信息，重开后需从原图更新');
			}
		}
		await this.load('convert');
	}

	request(q: Request) {
		return this.enqueue(() => respond(q, () => this.runCommand(q), REPLY_TOPIC_V2, () => this.lastAction));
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

	private async reviewSource(page: Page, manual: boolean) {
		const raw = await captureSource(page);
		const unknown = bindingState(raw).rows.filter(row => row.origin === 'unbound');
		if (!manual && !unknown.length)
			return false;
		const active = async () => !this.disposed && !this.transferring && (await readPage()).tabId === page.tabId;
		const panel = new BindingPanel(raw, JSON.stringify([page.parentProjectUuid, page.uuid]), async (_, choices) => {
			if (this.mapping !== panel || !await active())
				throw new Error('请回到原理图重新执行转换');
			this.transferring = true;
			try {
				const result = await transferPage(page, pageSimulation, false, { source: raw, choices });
				if (result instanceof Draft)
					throw new Error('目标图仍在绑定，请重新转换');
				await this.accept(result);
				this.mapping = undefined;
			}
			finally { this.transferring = false; }
			this.sendReadings();
			tell('已转换到仿真页。双击各主控导入固件，再点「Prelude → 运行 → 开始」');
		}, active, this.native?.map.bindings);
		this.mapping = panel;
		const first = unknown.find(row => /^U\d/i.test(row.ref)) ?? unknown[0];
		await panel.open(first?.uid);
		return true;
	}

	private async configure(owner?: string) {
		const view = this.draft ?? this.native;
		if (view && !this.page)
			return tell('要修改器件绑定，请先在原图更新到仿真页');
		if (!view?.raw || this.hostActive || this.native?.connected || this.sim || !await view.active())
			return tell('请先停止仿真，回到已转换的仿真页');
		if (owner)
			return this.bindingPanel(view).open(owner);
		const [pick] = await selected();
		const uid = view instanceof Draft
			? [...view.bodies].find(([, id]) => id === pick)?.[0]
			: pick === view.map.mcu ? view.board.mcu.uid : view.map.bodies.find(b => b.body === pick)?.uid;
		await this.bindingPanel(view).open(uid);
	}

	private bindingPanel(view: Draft | NativePage): BindingPanel {
		const page = this.page;
		if (!view.raw || !page)
			throw new Error('无法取得原图器件');
		const active = async () => !this.disposed && !this.transferring && !this.waitingForUpdate
			&& !this.sim && this.runState === 'idle' && !this.hostActive && view === (this.draft ?? this.native) && await view.active();
		return this.mapping ??= new BindingPanel(view.raw, JSON.stringify([page.parentProjectUuid, page.uuid]), async (board, choices) => {
			if (!await active())
				throw new Error('仿真状态已变化');
			this.remote.ensureFirmwareReady();
			this.transferring = true;
			try {
				const result = await applyBindings(page, view, board, choices, pageSimulation);
				await this.accept(result);
				this.mapping = undefined;
			}
			finally { this.transferring = false; }
			this.sendReadings();
			tell('接线已核验，双击主控导入固件，再从 Prelude 菜单开始');
		}, active, view instanceof Draft ? undefined : view.map.bindings);
	}

	async execute(command: Command | ImageCommand, interactive = true, uid?: string) {
		if (integrated && !uid && (isImageCommand(command) || command === 'unload'))
			return tell('请双击要操作的主控');
		if (this.transferring)
			return tell('正在核验仿真图，请稍候');
		if (command === 'transfer' || command === 'stage') {
			const source = await readPage();
			if (!this.page || source.tabId !== this.page.tabId || source.uuid !== this.page.uuid) {
				await this.dispose();
				return tell('原图已更换，请在新原图重新执行转换');
			}
			this.transferring = true;
			tell('正在转换整页并核对引脚，首次放置约需一分钟，请等候完成提示');
			try {
				await this.halt();
				await this.mapping?.close();
				this.mapping = undefined;
				if (integrated && interactive && !this.draft && await this.reviewSource(source, command === 'stage'))
					return;
				const transferred = await transferPage(this.page, pageSimulation, command === 'stage');
				if (transferred instanceof Draft) {
					if (this.native) {
						eda.sch_Event.removeEventListener(mouse);
						if (!integrated)
							eda.sch_Event.removeEventListener(engine);
					}
					this.native = undefined;
					this.prepared = undefined;
					this.firmware.reset();
					this.draft = transferred;
					this.waitingForUpdate = false;
					return interactive ? await this.configure() : undefined;
				}
				await this.accept(transferred);
				if (command === 'stage')
					return interactive ? await this.configure() : undefined;
			}
			finally { this.transferring = false; }
			this.sendReadings();
			tell('链路已核验 · 双击主控绑定固件，双击器件查看参数');
			return;
		}
		if (command === 'stop') {
			await this.dispose();
			return tell('已停止仿真并释放固件');
		}
		if (!(await this.stillHere())) {
			await this.dispose();
			return tell('已离开原图，旧会话已释放。请在当前页重新启动。');
		}
		if (command === 'startPrelude' || command === 'pausePrelude' || command === 'resumePrelude' || command === 'stopPrelude') {
			if (!this.native || this.draft) return tell('请先应用当前图页的器件绑定');
			return this.runPage(command);
		}
		if (command === 'map' && this.native?.map.direct)
			return tell('器件库已绑定实际引脚，在仿真页直接改线即可');
		if (command === 'map' || this.draft)
			return this.configure(uid);
		if (command === 'trace' && this.native) {
			if (this.native.board.controllers.length > 1)
				return tell('请双击要查看的主控');
			this.history.select(this.native.board.mcu.uid);
			await this.monitor();
			return;
		}
		if (integrated && this.native && command === 'meter')
			return void await this.monitor('@meter');
		if (!integrated && command === 'analyzer' && this.native)
			return void await this.monitor('@analyzer');
		if (command === 'clock' && this.standalone)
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
		if (command === 'convert' || isImageCommand(command))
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
		const packet = runInterval(sim, count, view.forwardMeters);
		if (sim.cpu.cycles() > before) {
			this.sampleSeq++;
			this.ticker.progress();
		}
		this.history.sample(sim);
		await view.renderOutputs(sim, packet, this.runId, this.sampleSeq);
	}

	async tick() {
		if (this.transferring)
			return;
		if (this.native) {
			const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
			if (!doc && this.native.map.direct && !this.hostActive && this.runState === 'idle' && !await this.native.tabOpen())
				return this.dispose();
			if (this.page && doc?.tabId === this.page.tabId) {
				if (!this.waitingForUpdate) {
					this.waitingForUpdate = true;
					await this.halt();
					tell('已停算，更新/转换可复用同一主控的固件');
				}
				return;
			}
			if (this.waitingForUpdate || (doc?.documentType != null && doc.documentType !== 9))
				return this.dispose();
		}
		const review = this.reviewPending && !this.hostActive && !this.sim && this.runState === 'idle';
		if (review)
			this.reviewPending = false;
		if (!(await this.stillHere(review)))
			return this.dispose();
		if (review)
			this.sendReadings();
		const sim = this.sim;
		if (!sim && !this.prepared)
			return;
		if (!sim)
			return;
		if (this.native?.followHost)
			await this.native.refreshSelection();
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
