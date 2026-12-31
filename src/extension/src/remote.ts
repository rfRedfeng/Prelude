import type { GeneratorConfig } from '../../core/devices/signal-generator.ts';
import type { ActionReceipt, Origin, Request, RunState } from './automation.ts';
import type { BindingPanel } from './binding-panel.ts';
import { bindingState } from './bindings.ts';
import type { Part } from './board.ts';
import type { Electrical } from './circuit.ts';
import type { Input, Variation } from './environment.ts';
import type { Image } from './firmware.ts';
import type { NativePage } from './native.ts';
import type { Observation } from './observation.ts';
import type { SramRequest } from './readings.ts';
import type { Simulation } from './session.ts';
import type { readPage } from './sheet.ts';
import { debugEnabled } from './debug.ts';
import { authorizedSource, PROTOCOL_VERSION, status, Upload } from './automation.ts';
import { Draft } from './draft.ts';
import { selectProcessor } from './firmware-bank.ts';
import type { ExampleAction } from './firmware-examples.ts';
import { bundledActions, isBundledExample } from './firmware-examples.ts';
import { targets } from './firmware.ts';
import { applySheetEdit, previewSheetEdit } from './lab-experiment.ts';
import { labBindings } from './lab-page.ts';

// The controller owns the editor and the single unified simulation runtime.
// Remote commands never spin up a second clock or bypass the page owner.
export interface Workspace {
	generators?: ReadonlyMap<string, GeneratorConfig>;
	page?: Awaited<ReturnType<typeof readPage>>;
	setInput: (uid: string, name: string, value: number) => void;
	view?: Draft | NativePage;
	busy: boolean;
	host: boolean;
	runState: RunState;
	runId?: string;
	lastRunId?: string;
	runControl?: Origin;
	sampleSeq: number;
	fault?: { message: string; hostState: string; solverState: string; at: string };
	lastAction?: ActionReceipt;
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
	startRun: (origin: Origin, options?: { paused?: boolean }) => Promise<Record<string, unknown>>;
	pauseRun: (origin: Origin, expectedRunId?: string) => Promise<Record<string, unknown>>;
	resumeRun: (origin: Origin, expectedRunId?: string) => Promise<Record<string, unknown>>;
	stopRun: (origin: Origin, expectedRunId?: string) => Promise<Record<string, unknown>>;
	closePage: () => Promise<Record<string, unknown>>;
	advanceRun: (us: number, expectedRunId?: string) => Promise<Record<string, unknown>>;
	debugRun: (uid: string, op: 'inspect' | 'step' | 'runToPC', core?: number, address?: number, expectedRunId?: string) => Promise<Record<string, unknown>>;
	inputRun: (ref: string, name: string, value: number, expectedRunId?: string) => Promise<Record<string, unknown>>;
	resultRun: (memory?: SramRequest, expectedRunId?: string) => Record<string, unknown>;
	captureRun: (ref: string, ms: number, expectedRunId?: string) => Record<string, unknown>;
	samplesRun: (ref: string, startedAt: string, id: number, index: number, expectedRunId?: string) => Record<string, unknown>;
}

const READ_ONLY_METHODS = new Set(['status', 'result', 'samples', 'bindings', 'preflight', 'sheet_preview']);
const RUN_SCOPED_METHODS = new Set(['pause', 'resume', 'capture', 'page_debug', 'advance', 'input']);
const MAX_RECEIPTS = 64;

interface CachedReceipt {
	method: string;
	frame?: string;
	runId?: string;
	fingerprint: string;
	value: unknown;
}

function canonicalParams(params: Record<string, unknown>) {
	return JSON.stringify(
		Object.entries(params)
			.filter(([key, value]) => key !== 'actionId' && value !== undefined)
			.sort(([a], [b]) => a.localeCompare(b)),
	);
}

export class RemoteCoordinator {
	private upload = new Upload();
	private receipts = new Map<string, CachedReceipt>();
	private history: Observation;
	private context: () => Workspace;

	constructor(history: Observation, context: () => Workspace) {
		this.history = history;
		this.context = context;
	}

	get hasPendingUpload() { return !!this.upload.pending; }

	ensureFirmwareReady() {
		if (this.upload.pending)
			throw new Error('固件仍在传输，请完成上传或调用 cosim_cancel_upload 取消。已绑定的固件保持不变。');
	}

	cancelUpload() {
		const hadPending = !!this.upload.pending;
		this.upload.clear();
		return { cancelled: true, hadPending };
	}

	stop() {
		this.upload.clear();
	}

	private rememberReceipt(actionId: string | undefined, entry: CachedReceipt) {
		if (!actionId)
			return;
		this.receipts.set(actionId, entry);
		while (this.receipts.size > MAX_RECEIPTS) {
			const first = this.receipts.keys().next().value;
			if (first !== undefined)
				this.receipts.delete(first);
		}
	}

	private actionConflict(actionId: string) {
		return Object.assign(new Error(`动作编号 ${actionId} 与已有请求冲突或已过期，请使用新的 actionId`), {
			code: 'action_conflict',
		});
	}

	private async state() {
		const w = this.context();
		const page = await status();
		const ready = !!w.view && !w.busy && page.page !== 'schematic' && await w.view.active();
		const nativeView = ready && w.view && !(w.view instanceof Draft) ? w.view : undefined;
		const board = nativeView?.board;
		const hostActive = w.host || w.runState !== 'idle';
		const control = w.runControl ?? (nativeView?.followHost ? 'eda' : 'prelude');
		return {
			...page,
			protocolVersion: PROTOCOL_VERSION,
			capabilities: {
				protocolVersion: PROTOCOL_VERSION,
				unifiedRuntime: true,
				preflight: true,
				pageDebug: true,
				sheetEdit: true,
			},
			source: ready ? (w.page?.uuid ?? (nativeView?.map.source || undefined)) : page.source,
			ready,
			sheetVersion: nativeView?.sheetVersion || undefined,
			sourceVersion: nativeView?.sourceVersion || undefined,
			targetVersion: nativeView?.targetVersion || undefined,
			sync: nativeView ? nativeView.syncStatus() : undefined,
			state: w.runState,
			runId: w.runId ?? null,
			lastRunId: w.lastRunId ?? null,
			sampleSeq: w.sampleSeq,
			running: w.runState === 'running' || w.runState === 'paused' || w.runState === 'starting',
			upload: ready ? this.upload.pending : undefined,
			hostActive,
			fault: w.fault ?? null,
			lastAction: w.lastAction ?? null,
			nativePlayback: nativeView?.followHost ? (w.paused ? 'paused' : 'running') : 'detached',
			hostClock: hostActive && ready
				? {
						control,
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
			analyzer: nativeView ? nativeView.uniqueRef('analyzer') : undefined,
			scope: nativeView ? nativeView.uniqueRef('scope') : undefined,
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

	private async openDevice(w: Workspace, view: NativePage, p: Request['params']) {
		if (!p.ref)
			throw new Error('缺少器件位号');
		// SDK placements need not emit an edit event in the menu context.
		if (w.runState === 'idle' && !w.host && !view.board.parts.some(part => part.ref === p.ref))
			await view.rebuild();
		const device = view.instruments.find(item => item.body.ref === p.ref);
		const parts = view.board.parts.filter(part => part.ref === p.ref);
		if (parts.length + Number(!!device) !== 1)
			throw new Error('图上未找到唯一的目标器件，请检查位号和接线');
		const uid = device?.uid ?? parts[0].uid;
		if (!await w.open(uid))
			throw new Error('未能打开器件面板');
		return { opened: true, ref: p.ref, frame: p.frame };
	}

	async execute(q: Request) {
		if (q.protocolVersion !== undefined && q.protocolVersion !== PROTOCOL_VERSION) {
			throw Object.assign(new Error(`协议版本不兼容（期望 ${PROTOCOL_VERSION}，收到 ${String(q.protocolVersion)}）`), {
				code: 'protocol_mismatch',
			});
		}
		const actionId = q.actionId ?? q.params.actionId;
		const w = this.context();
		const p = q.params;
		const origin: Origin = q.origin ?? 'mcp';
		const fingerprint = canonicalParams(p);

		if (q.method === 'status')
			return this.state();
		if (q.method === 'convert') {
			const page = await authorizedSource(q);
			if (actionId && this.receipts.has(actionId)) {
				const cached = this.receipts.get(actionId)!;
				if (cached.method === 'convert' && cached.fingerprint === fingerprint)
					return cached.value;
				throw this.actionConflict(actionId);
			}
			if (!w.page || w.runState !== 'idle' || w.host || page.tabId !== w.page.tabId || page.parentProjectUuid !== w.page.parentProjectUuid)
				throw new Error('已有仿真或目标原图已切换');
			await w.convert(p.manual === true);
			const state = await this.state();
			if (!state.ready)
				throw new Error('尚未核实转换目标');
			this.rememberReceipt(actionId, { method: 'convert', fingerprint, value: state });
			return state;
		}

		const view = w.view;
		if (!view || !p.frame || p.frame !== (view instanceof Draft ? view.frame : view.map.frame))
			throw new Error('图框不匹配，请核对当前仿真页');

		if (p.runId && RUN_SCOPED_METHODS.has(q.method)) {
			if (!w.runId)
				throw Object.assign(new Error('当前没有活动运行，运行编号已失效'), { code: 'run_mismatch' });
			if (w.runId !== p.runId)
				throw Object.assign(new Error('运行编号不匹配，拒绝操作旧运行'), { code: 'run_mismatch' });
		}
		if (p.runId && q.method === 'stop') {
			if (w.runId && w.runId !== p.runId)
				throw Object.assign(new Error('运行编号不匹配，拒绝停止其他运行'), { code: 'run_mismatch' });
			if (!w.runId && w.lastRunId !== p.runId)
				throw Object.assign(new Error('运行编号不匹配，拒绝停止未知运行'), { code: 'run_mismatch' });
		}

		if (actionId && !READ_ONLY_METHODS.has(q.method) && this.receipts.has(actionId)) {
			const cached = this.receipts.get(actionId)!;
			const sameAction = cached.method === q.method && cached.frame === p.frame && cached.fingerprint === fingerprint;
			let sameRun = true;
			if (q.method === 'stop') {
				sameRun = (!w.runId && cached.runId !== undefined && w.lastRunId === cached.runId)
					|| (w.runId !== undefined && w.runId === cached.runId)
					|| (!w.runId && !w.lastRunId && !cached.runId);
			}
			else if (q.method === 'start' || RUN_SCOPED_METHODS.has(q.method)) {
				sameRun = !!w.runId && cached.runId === w.runId;
			}
			if (sameAction && sameRun)
				return cached.value;
			throw this.actionConflict(actionId);
		}

		const record = (value: unknown) => {
			const returnedRunId = value && typeof value === 'object' && typeof (value as Record<string, unknown>).runId === 'string'
				? (value as Record<string, unknown>).runId as string
				: undefined;
			const boundRunId = q.method === 'start' || q.method === 'stop' || RUN_SCOPED_METHODS.has(q.method)
				? (returnedRunId ?? p.runId ?? w.runId ?? w.lastRunId)
				: undefined;
			this.rememberReceipt(actionId, { method: q.method, frame: p.frame, runId: boundRunId, fingerprint, value });
			return value;
		};

		if (q.method === 'cancel_upload')
			return record({ frame: p.frame, ...this.cancelUpload() });
		if (q.method === 'stop')
			return record(await w.stopRun(origin, p.runId));
		if (q.method === 'close_page') {
			this.upload.clear();
			return record(await w.closePage());
		}
		if (w.busy || !await view.active())
			throw new Error('图页已切换或正在更新');
		if (!(view instanceof Draft) && view.map.direct && q.method === 'bindings') {
			if (w.runState === 'idle' && !w.host)
				await view.rebuild();
			return labBindings(view.board, view.sheetVersion);
		}
		if (q.method === 'bindings') {
			// Reopening a paired sheet restores a verified source snapshot, but
			// does not grant an editable source tab to the mapping panel.
			if (!(view instanceof Draft) && !w.page && view.raw && view.map.source)
				return { ...bindingState(view.raw, view.map.bindings), variants: {} };
			return w.configure(view).state();
		}
		if (q.method === 'open' && !(view instanceof Draft))
			return record(await this.openDevice(w, view, p));
		if (q.method === 'sheet_preview') {
			if (view instanceof Draft || !view.map.direct)
				throw new Error('仅直接绘制的仿真页支持图纸操作预览');
			if (!Array.isArray(p.ops))
				throw new Error('缺少 ops 操作清单');
			return previewSheetEdit(view.map.project, view.map.frame, p.ops);
		}
		if (q.method === 'sheet_apply') {
			if (view instanceof Draft || !view.map.direct)
				throw new Error('仅直接绘制的仿真页支持图纸编辑');
			if (w.runState !== 'idle' || w.host)
				throw new Error('请先停止正在运行的仿真，再修改图纸');
			if (!p.sheetVersion)
				throw new Error('缺少 sheetVersion，请先调用 cosim_sheet_preview');
			if (!Array.isArray(p.ops))
				throw new Error('缺少 ops 操作清单');
			const res = await applySheetEdit(view.map.project, view.map.frame, p.sheetVersion, p.ops);
			await view.rebuild();
			return record(res);
		}

		if (w.runState !== 'idle' && ['apply', 'preflight', 'firmware'].includes(q.method))
			throw new Error('请先停止正在运行的仿真');

		if (q.method === 'apply') {
			if (!(view instanceof Draft) && view.map.direct)
				throw new Error('示例页使用库器件的实际引脚，请在图上更换器件或接线');
			await w.configure(view).commit(p.bindings!, p.remember);
			return record(await this.state());
		}
		if (view instanceof Draft)
			throw new Error('请先完成器件绑定与接线核验');

		let out: unknown;
		switch (q.method) {
			case 'preflight':
				out = await view.preflight();
				break;
			case 'firmware':
				out = await this.firmware(w, view, p);
				break;
			case 'start':
				this.ensureFirmwareReady();
				out = await w.startRun(origin, { paused: p.paused === true });
				break;
			case 'pause':
				out = await w.pauseRun(origin, p.runId);
				break;
			case 'resume':
				out = await w.resumeRun(origin, p.runId);
				break;
			case 'capture':
				out = w.captureRun(p.ref!, p.ms!, p.runId);
				break;
			case 'samples':
				return w.samplesRun(p.ref!, p.startedAt!, p.id!, p.index!, p.runId);
			case 'page_debug':
				out = await w.debugRun(p.uid!, p.op!, p.core, p.address, p.runId);
				break;
			case 'advance':
				out = await w.advanceRun(p.us!, p.runId);
				break;
			case 'input':
				out = await w.inputRun(p.ref!, p.name!, p.value!, p.runId);
				break;
			case 'result':
				return w.resultRun(p.memory, p.runId);
			default:
				throw new Error('未知仿真指令');
		}
		return record(out);
	}
}
