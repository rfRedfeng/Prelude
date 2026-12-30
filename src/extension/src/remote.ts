import type { GeneratorConfig } from '../../core/devices/signal-generator.ts';
import type { Request } from './automation.ts';
import type { BindingPanel } from './binding-panel.ts';
import type { Part } from './board.ts';
import type { Electrical } from './circuit.ts';
import type { Input, Variation } from './environment.ts';
import type { Image } from './firmware.ts';
import type { NativePage } from './native.ts';
import type { Observation } from './observation.ts';
import type { Simulation } from './session.ts';
import type { readPage } from './sheet.ts';
import { debugEnabled } from './debug.ts';
import { Acceptance } from './acceptance.ts';
import { authorizedSource, status, Upload } from './automation.ts';
import { Draft } from './draft.ts';
import { completeImages, selectProcessor } from './firmware-bank.ts';
import type { ExampleAction } from './firmware-examples.ts';
import { bundledActions, isBundledExample } from './firmware-examples.ts';
import { targets } from './firmware.ts';
import { labBindings } from './lab-page.ts';
import { observations, sramReading } from './readings.ts';

// The controller owns the editor. Tasks only see the verified current page,
// registration choices and the same firmware and instruments as a menu action.
export interface Workspace {
	generators?: ReadonlyMap<string, GeneratorConfig>;
	page?: Awaited<ReturnType<typeof readPage>>;
	setInput: (uid: string, name: string, value: number) => void;
	view?: Draft | NativePage;
	busy: boolean;
	host: boolean;
	playback?: Simulation;
	stalled: boolean;
	paused: boolean;
	images: ReadonlyMap<string, Image>;
	inputs: Map<string, Input[]>;
	electrical: Electrical;
	variations: ReadonlyMap<string, Variation>;
	configure: (view: Draft | NativePage) => BindingPanel;
	convert: (manual: boolean) => Promise<void>;
	open: (uid: string) => Promise<boolean | undefined>;
	example: (action: ExampleAction, part: Part) => Promise<Image | undefined>;
	asset: (name: string) => Promise<Uint8Array>;
	bind: (part: Part, image?: Image) => void | Promise<void>;
}

export class RemoteCoordinator {
	private upload = new Upload();
	private acceptance: Acceptance;
	private history: Observation;
	private context: () => Workspace;
	constructor(history: Observation, context: () => Workspace) {
		this.history = history;
		this.context = context;
		this.acceptance = new Acceptance(history);
	}

	get running() { return this.acceptance.running; }
	get current() { return this.acceptance.current; }
	ensureFirmwareReady() {
		if (this.upload.pending)
			throw new Error('固件仍在传输，请完成上传或通过 cosim_stop 取消。已绑定的固件保持不变。');
	}

	stop() {
		this.acceptance.stop();
		this.upload.clear();
	}

	private async state() {
		const w = this.context();
		const page = await status();
		const ready = !!w.view && !w.busy && page.page !== 'schematic' && await w.view.active();
		const board = ready && w.view && !(w.view instanceof Draft) ? w.view.board : undefined;
		return {
			...page,
			capabilities: { preflight: true, pageDebug: true },
			source: ready ? w.page?.uuid : page.source,
			ready,
			running: this.running,
			upload: ready ? this.upload.pending : undefined,
			hostActive: w.host,
			hostClock: w.host && ready
				? {
						control: w.view && !(w.view instanceof Draft) && w.view.followHost ? 'eda' : 'prelude',
						phase: !w.playback ? 'inactive' : w.paused ? 'paused' : w.stalled ? 'stalled' : w.playback.cpu.cycles() === 0 ? 'starting' : 'running',
						us: w.playback ? w.playback.cpu.cycles() / w.playback.cpu.cycles_per_us() : 0,
					}
				: undefined,
			file: board?.controllers.length === 1 ? w.images.get(board.mcu.uid)?.name : undefined,
			controllers: board?.controllers.map(({ part }) => ({
				uid: part.uid,
				ref: part.ref,
				profile: part.profile,
				target: targets.get(part.profile).id,
				engine: targets.get(part.profile).engine,
				architecture: targets.get(part.profile).architecture,
				debug: debugEnabled(part.profile),
				original: part.props['Manufacturer Part'] ?? null,
				file: w.images.get(part.uid)?.name ?? null,
			})),
			analyzer: ready && w.view && !(w.view instanceof Draft) ? w.view.uniqueRef('analyzer') : undefined,
		};
	}

	private async firmware(w: Workspace, view: NativePage, p: Request['params']) {
		const mcu = selectProcessor(view.board, p);
		// Only replace a previously verified image after the entire new one
		// passes inspection. A partial transfer must not start the old file.
		if (!p.example) {
			const { next, image } = this.upload.chunk(p, mcu);
			if (image)
				await w.bind(mcu, image);
			return { frame: p.frame, ref: mcu.ref, uid: mcu.uid, next, name: p.name };
		}
		if (!isBundledExample(p.example) || p.hex != null)
			throw new Error('不支持该示例');
		const image = await w.example(bundledActions[p.example], mcu);
		if (!image || !await view.active())
			throw new Error('无法加载示例或图页已切换');
		this.upload.clear();
		await w.bind(mcu, image);
		return { frame: p.frame, ref: mcu.ref, uid: mcu.uid, name: image.name, size: image.bytes.length, example: image.example };
	}

	private async instrument(w: Workspace, view: NativePage, { method, params: p }: Request) {
		if (!p.ref)
			throw new Error('缺少器件位号');
		// SDK placements need not emit an edit event in the menu context.
		if (method === 'open' && !this.running && !w.host && !view.board.parts.some(part => part.ref === p.ref))
			await view.rebuild();
		const device = view.instruments.find(item => item.body.ref === p.ref);
		const parts = view.board.parts.filter(part => part.ref === p.ref);
		if (parts.length + Number(!!device) !== 1)
			throw new Error('图上未找到唯一的目标器件，请检查位号和接线');
		if (method === 'open') {
			const uid = device?.uid ?? parts[0].uid;
			if (!await w.open(uid))
				throw new Error('未能打开器件面板');
			return { opened: true, ref: p.ref, frame: p.frame };
		}
		if (!this.current || !device || device.clips.length < 2 || !device.clips.some(c => c.channel === 'GND') || !this.current.recorder)
			throw new Error('请先连接分析仪的参考地和信号线，再启动验收');
		const { run } = this.history;
		const recorder = this.history.recorderFor(device);
		if (method === 'capture') {
			recorder.request(p.ms!);
			return { startedAt: run?.startedAt, ...recorder.status(false) };
		}
		const chunk = p.startedAt && p.startedAt === run?.startedAt && recorder.chunk(p.id!, p.index!);
		if (!chunk)
			throw new Error('采集还未完成、记录已更换或分块编号无效');
		return { ...chunk, startedAt: p.startedAt };
	}

	async execute(q: Request) {
		const w = this.context();
		const p = q.params;
		if (q.method === 'status')
			return this.state();
		if (q.method === 'convert') {
			const page = await authorizedSource(q);
			if (!w.page || this.running || w.host || page.tabId !== w.page.tabId || page.parentProjectUuid !== w.page.parentProjectUuid)
				throw new Error('已有仿真或目标原图已切换');
			await w.convert(p.manual === true);
			const state = await this.state();
			if (!state.ready)
				throw new Error('尚未核实转换目标');
			return state;
		}
		const view = w.view;
		if (!view || !p.frame || p.frame !== (view instanceof Draft ? view.frame : view.map.frame))
			throw new Error('图框不匹配，请核对当前仿真页');
		if (q.method === 'stop') {
			this.stop();
			return { stopped: true, hostActive: w.host };
		}
		if (w.busy || !await view.active())
			throw new Error('图页已切换或正在更新');
		if (!(view instanceof Draft) && view.map.direct && q.method === 'bindings') {
			if (!this.running && !w.host)
				await view.rebuild();
			return labBindings(view.board);
		}
		if (q.method === 'bindings')
			return w.configure(view).state();
		if (q.method === 'open' && !(view instanceof Draft))
			return this.instrument(w, view, q);
		if (w.host && (q.method === 'result' || q.method === 'input')) {
			if (!w.playback || view instanceof Draft || !view.ownsOutput)
				throw new Error('Prelude 会话已打开，固件还未运行');
			if (q.method === 'input') {
				const part = w.playback.board.sensors.find(s => s.ref === p.ref);
				if (!part || !p.name || !Number.isFinite(p.value))
					throw new Error('请输入当前传感器位号、参数和有效数值');
				w.setInput(part.uid, p.name, p.value!);
			}
			return {
				mode: 'playback',
				clock: 'native',
				control: view.followHost ? 'eda' : 'prelude',
				paused: w.paused,
				startedAt: this.history.run?.startedAt,
				...observations(w.playback),
				...(q.method === 'result' && p.memory && { memory: sramReading(w.playback, p.memory) }),
			};
		}
		if (w.host || (this.running && ['apply', 'preflight', 'firmware', 'start'].includes(q.method)))
			throw new Error('请先停止正在运行的仿真');
		if (q.method === 'apply') {
			if (!(view instanceof Draft) && view.map.direct)
				throw new Error('示例页使用库器件的实际引脚，请在图上更换器件或接线');
			await w.configure(view).commit(p.bindings!, p.remember);
			return this.state();
		}
		if (view instanceof Draft)
			throw new Error('请先完成器件绑定与接线核验');
		switch (q.method) {
			case 'preflight': return view.preflight();
			case 'firmware': return this.firmware(w, view, p);
			case 'start':
				this.ensureFirmwareReady();
				return this.acceptance.start(view, completeImages(view.board, w.images), w.asset, w.inputs, w.images, w);
			case 'capture':
			case 'samples': return this.instrument(w, view, q);
			case 'page_debug': return this.acceptance.debug(p.uid!, p.op!, p.core, p.address);
			case 'advance': return this.acceptance.advance(p.us!);
			case 'input':
				this.acceptance.set(p.ref!, p.name!, p.value!);
				return this.acceptance.result();
			case 'result': return this.acceptance.result(p.memory);
			default: throw new Error('未知仿真指令');
		}
	}
}
