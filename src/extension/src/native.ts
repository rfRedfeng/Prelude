import { catalogueBinding } from './catalogue.ts';
import type { InstrumentBinding } from './analyzer-device.ts';
import type { Choices } from './bindings.ts';
import type { Board, Part } from './board.ts';
import type { Device } from './devices.ts';
import type { Source } from './draft.ts';
import type { Tap } from './instrument.ts';
import type { DeviceRef } from './placement.ts';
import type { Frame } from './port-engine.ts';
import type { Terminal } from './probes.ts';
import type { Simulation } from './session.ts';
import { bindInstruments, restoreAnalyzerValue } from './analyzer-device.ts';
import { bindingState, compileBindings } from './bindings.ts';
import { convert, extraParts, originalParts } from './board.ts';
import { solve } from './circuit.ts';
import { coordinate } from './coordinator.ts';
import { channels, intensity, plan, savedSupplies } from './devices.ts';
import { displayLayout } from './display-layout.ts';
import { componentMarkers } from './display-markers.ts';
import { Draft } from './draft.ts';
import { canonicalWire, instrumentWires, matchesMeterLeads, routes } from './instrument-wires.ts';
import { connect, locate } from './instrument.ts';
import { readLabPage } from './lab-page.ts';
import { hasLabController, monitorProperties } from './lab-parts.ts';
import { instruments, measuredNetworks, measuredPins } from './meters.ts';
import { connectNamedSignals } from './named-signals.ts';
import { placementAngle, placementResolver } from './placement.ts';
import { terminals } from './probes.ts';
import { displayReadings } from './readings.ts';
import { SheetDisplays } from './sheet-displays.ts';
import { body, definition, isSerialProfile, mqttProfile } from './registry.ts';
import { readPage, readRawPage } from './sheet.ts';
import { restoreSimulationSymbols, simulationFlags } from './simulation-symbol.ts';
import { checkValues, copyValue, emptyValueRefs, EmptyValues } from './simulation-values.ts';
import { applySupplyFlags } from './supply-flags.ts';

export { canonicalWire, matchesMeterLeads, routes } from './instrument-wires.ts';

const key = 'CosimPageV2';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function check<T>(value: T, message: string): asserts value is NonNullable<T> {
	if (!value)
		throw new Error(message);
}

type Doc = Awaited<ReturnType<typeof readPage>>;
interface Element { getState_PrimitiveId: () => string }
const id = (p: Element) => p.getState_PrimitiveId();
const parts = () => eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType, false);

export function tabs(tree?: IDMT_EditorSplitScreenItem): IDMT_EditorTabItem[] {
	return tree?.tabs ?? tree?.children?.flatMap(tabs) ?? [];
}

function readWire(item: ISCH_PrimitiveWire) {
	return canonicalWire({ line: item.getState_Line(), net: item.getState_Net() });
}

// 4.1.128 repeats CircId as label (Led-19, Switch-28). These IDs
// belong to this export only. Explicit schematic designators take priority.
function channelReference(entry: string) {
	const ref = entry.match(/\sDesignator="([^"]+)"/i)?.[1];
	if (ref) return ref;
	const channel = entry.match(/\sCircId="([^"]+)"/)?.[1];
	for (const [, value] of entry.matchAll(/\s(?:label|name)="([^"]+)"/gi)) {
		if (value !== channel) return value;
	}
	return undefined;
}

function frameId(all: ISCH_PrimitiveComponent[]) {
	const frames = all.filter(p => p.getState_ComponentType() === 'sheet');
	check(frames.length === 1, '无法确认当前图框');
	return id(frames[0]);
}

async function sheet() {
	return frameId(await eda.sch_PrimitiveComponent.getAll());
}

// Both paired and direct pages use the exclusive firmware engine.
// Never fall through to another solver after recognising this marker.
export async function pairedFrame(hasLabSession?: (direct: boolean) => boolean | Promise<boolean>) {
	const items = await parts();
	if (items.some(p => p.getState_OtherProperty()?.CosimDraft))
		throw new Error('这张图仍在绑定器件。请先在「器件与引脚映射」中应用并核验接线。');
	const direct = !items.some(p => p.getState_OtherProperty()?.[key]);
	if (direct && !hasLabController(items))
		return;
	const frame = await sheet();
	if (hasLabSession && !await hasLabSession(direct))
		throw new Error('请在 Prelude 菜单停止，双击本页主控导入固件，再点开始');
	check(await sheet() === frame, '恢复期间已切换图页，请重新开始');
	return frame;
}

async function extras() {
	const groups = await Promise.all([
		eda.sch_PrimitiveArc.getAll(),
		eda.sch_PrimitiveRectangle.getAll(),
		eda.sch_PrimitiveObject.getAll(),
		eda.sch_PrimitiveBus.getAll(),
	]);
	return groups.some(g => g.length);
}

export async function captureSource(page: Doc) {
	const raw = await readRawPage(page.uuid);
	const all = await eda.sch_PrimitiveComponent.getAll();
	const unsupported = all.filter(p => !['sheet', 'part', 'netflag'].includes(p.getState_ComponentType()));
	check(!unsupported.length && !await extras() && !(await eda.sch_PrimitivePolygon.getAll()).length
		&& !(await eda.sch_PrimitiveCircle.getAll()).length && !(await eda.sch_PrimitiveText.getAll()).length,	'本版仅支持单页图，含总线、附图、独立文字或特殊符号时停止，避免丢图');
	for (const wire of raw.wires) canonicalWire(wire);
	const flags = all.filter(p => p.getState_ComponentType() === 'netflag').map(p => ({
		net: p.getState_Net() ?? '',
		x: p.getState_X(),
		y: p.getState_Y(),
		rotation: p.getState_Rotation(),
	}));
	const powered = applySupplyFlags(raw.wires, flags);
	raw.wires = connectNamedSignals(powered, raw.symbols, raw.components);
	check((await readPage()).tabId === page.tabId, '读图期间已切页');
	return raw;
}

// Keep the existing true (pin-level) and false (DC) callers. The independent
// port engine samples voltages but still handles sensors at transaction level.
type PageSimulation = boolean | 'standalone';

async function prepare(raw: Source, board: Board, simulation: PageSimulation, placing: boolean) {
	board.pinSimulation = simulation === true;
	board.portSimulation = simulation === 'standalone';
	check(board.pinSimulation || !extraParts(board).length, '电容、三极管、显示屏、串口连接器、信号发生器和 SPI Flash 需要逐位电气内核');
	solve(board, new Set(), 0, 0);
	const design = plan(board);
	const library = await eda.lib_LibrariesList.getSystemLibraryUuid();
	check(library, '系统仿真库不可用');
	const chips = new Map<string, DeviceRef>();
	if (!placing)
		return { board, design, library, chips };
	const resolve = placementResolver(raw, library);
	for (const part of originalParts(board)) {
		const original = raw.devices.get(part.uid);
		if (original && original.uuid === part.props.Device) {
			chips.set(part.uid, await resolve(part.uid, part.ref, original));
			continue;
		}
		check(part.model !== 'OPEN', `${part.ref} 无法定位原符号库`);
		const { match } = definition(part.profile);
		const lcsc = part.props['Supplier Part'] || match.lcsc;
		const mpn = part.props['Manufacturer Part'] || match.mpn;
		check(lcsc && /^C\d+$/.test(lcsc), `${part.ref} 缺少立创料号，无法放置原器件`);
		const matches = (await eda.lib_Device.getByLcscIds(lcsc!, undefined, true)).filter(p => p.name === mpn || p.uuid === part.props.Device);
		check(matches.length === 1, `无法定位器件 ${mpn}`);
		chips.set(part.uid, matches[0]);
	}
	return { board, design, library, chips };
}

interface Mapping {
	direct?: true;
	source: string;
	target: string;
	project: string;
	frame: string;
	mcu: string;
	bodies: { uid: string; body: string }[];
	layout: string;
	wires: string[];
	wireState: string;
	bindings?: Choices;
}

// Read only an already open, exactly paired source. Do not create/open a
// document, resolve a library, run conversion, or persist anything here.
export async function captureOpenSource(map: Mapping) {
	const editor = eda.dmt_EditorControl;
	const open = tabs(await editor.getSplitScreenTree());
	const source = `${map.source}@${map.project}`;
	const matches = open.filter(t => t.documentType === 1 && t.tabId === source);
	if (!matches.length)
		return;
	check(matches.length === 1 && open.filter(t => t.documentType === 9 && t.tabId === map.target).length === 1,
		'无法唯一确认原理图和仿真页');
	const verify = async () => {
		const page = await readPage();
		check(page.tabId === source && page.uuid === map.source && page.parentProjectUuid === map.project
			&& (await eda.dmt_Project.getCurrentProjectInfo())?.uuid === map.project, '原理图页或所属工程已变');
		return page;
	};
	try {
		check(await editor.activateDocument(source), '无法切换到已打开的原理图页');
		await sleep(500);
		const raw = await captureSource(await verify());
		await verify();
		return raw;
	}
	finally {
		check(await editor.activateDocument(map.target), '无法返回配对的仿真页');
		await sleep(500);
	}
}

function legacyLayout(board: Board) {
	return JSON.stringify([...board.parts, ...board.omitted ?? []].map(p => [p.uid, p.ref, p.x, p.y, p.rotation, p.mirror, p.model, p.farads ?? p.ohms, p.props['Supplier Part'], p.pins.map(q => [q.number, q.x, q.y]).sort()]).sort());
}

// The footprint and all physical anchors are immutable, including unused
// pins. The active processor and its port map are session configuration.
export function layout(board: Board, raw: Source) {
	const controllers = new Set(board.controllers.map(c => c.part.uid));
	const parts = [...board.parts, ...board.omitted ?? []].map((p) => {
		const mcu = controllers.has(p.uid);
		const symbol = mcu ? raw.symbols.find(s => s.uid === p.uid)! : p;
		const model = mcu ? ['mcu', p.props.Device, p.props.Symbol] : p.model;
		const pads = symbol.pins.map(q => [q.number, q.x, q.y]).sort();
		return [p.uid, p.ref, p.x, p.y, p.rotation, p.mirror, model, p.farads ?? p.ohms, p.props['Supplier Part'], pads];
	});
	return `physical1:${JSON.stringify(parts.sort())}`;
}

function wireState(wires: ISCH_PrimitiveWire[]) {
	return JSON.stringify(wires.map(w => [id(w), readWire(w)]).sort());
}

export async function directContext() {
	const project = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid;
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	check(project, '请先打开实验工程');
	check((doc?.documentType ?? 9) === 9, '请先打开本工程中的 SimulIDE 页');
	const available = tabs(await eda.dmt_EditorControl.getSplitScreenTree()).filter(t =>
		t.documentType === 9 && t.tabId.endsWith(`@${project}`) && (!doc?.tabId || doc.tabId === t.tabId));
	// Some 4.1 clients return undefined metadata for a SimulIDE document.
	// The frame, not the title, uniquely identifies the page in that case.
	check(available.length, '未找到当前工程的 SimulIDE 页');
	const all = await eda.sch_PrimitiveComponent.getAll();
	check(all.every(p => ['sheet', 'part', 'netflag'].includes(p.getState_ComponentType())), '仿真图有不支持的特殊器件');
	return { project, frame: frameId(all), target: available.length === 1 ? available[0].tabId : '', items: await parts() };
}

export async function openLabPage() {
	const { project, frame, target, items } = await directContext();
	const data = await readLabPage(items);
	const view = new NativePage({
		direct: true,
		frame,
		target,
		project,
		source: '',
		mcu: data.board.mcu.id,
		bodies: [],
		layout: '',
		wires: [],
		wireState: '',
	}, data.board, { devices: [], wires: [] });
	await view.ensure();
	view.setLab(data);
	return view;
}

export class NativePage {
	map: Mapping;
	raw?: Source;
	source: Board;
	board: Board;
	design: ReturnType<typeof plan>;
	taps: Tap[] = [];
	instruments: InstrumentBinding[] = [];

	instrument(uid: string) {
		return this.instruments.find(item => item.uid === uid);
	}

	uniqueRef(kind: InstrumentBinding['kind']) {
		const matches = this.instruments.filter(device => device.kind === kind);
		return matches.length === 1 ? matches[0].body.ref : undefined;
	}

	terminals: Terminal[] = [];
	measured: number[] = [];
	measuredNets = new Set<string>();
	resistorOrder: string[] = [];
	xml = '';
	contacts = new Map<string, { uid: string; closed: boolean }>();
	lights = new Map<string, string>();
	connected = false;
	private displays?: SheetDisplays;
	private switchIds: string[] = [];
	private selectionChanged = false;
	private preselected = false;
	forwardMeters = false;
	followHost = false;
	paused = false;
	// Only the exclusive solver may send native simulation frames.
	ownsOutput = false;
	stamp = 0;
	last = '';
	sheetVersion = '';
	sourceVersion = '';
	targetVersion = '';
	constructor(map: Mapping, board: Board, design = plan(board)) {
		this.map = map;
		this.source = board;
		this.board = board;
		this.design = design;
		if (!map.direct && map.wireState)
			this.sourceVersion = map.wireState;
	}

	// Native ERC may block START altogether. Inspect Values only when the MCU
	// panel opens or the drawing changes, never on every simulation tick.
	emptyValues: string[] = [];
	async tabOpen() {
		const open = tabs(await eda.dmt_EditorControl.getSplitScreenTree());
		return open.some(t => t.documentType === 9 && (this.map.target ? t.tabId === this.map.target : t.tabId.endsWith(`@${this.map.project}`)));
	}

	async active(reviewValues = false) {
		const current = await eda.dmt_Project.getCurrentProjectInfo();
		if (current?.uuid !== this.map.project)
			return false;
		try {
			return await this.matchesFrame(reviewValues);
		}
		catch (error) {
			// 4.1.128 can report no document both on Start and on a working
			// SimulIDE sheet. Only treat the SDK's missing-page error as tab exit.
			if (String(error).includes('dmt_EditorControl.openDocument')
				&& !await eda.dmt_SelectControl?.getCurrentDocumentInfo())
				return false;
			if (!await this.tabOpen())
				return false;
			throw error;
		}
	}

	private async matchesFrame(reviewValues: boolean) {
		const api = eda.sch_PrimitiveComponent;
		if (!reviewValues && typeof api.getAllPrimitiveId === 'function') {
			// The host serializes symbols, attributes and firmware page maps in
			// getAll(). For page identity a unique current-sheet ID is sufficient.
			const frames = await api.getAllPrimitiveId('sheet' as ESCH_PrimitiveComponentType, false);
			return frames?.length === 1 && frames[0] === this.map.frame;
		}
		const all = await api.getAll();
		if (frameId(all) !== this.map.frame)
			return false;
		if (reviewValues)
			this.emptyValues = emptyValueRefs(all.filter(p => p.getState_ComponentType() === 'part'));
		return true;
	}

	async ensure() {
		check(await this.active(), '已离开绑定的仿真页');
	}

	switchFor(primitive: string) {
		const body = this.map.bodies.find(b => b.body === primitive);
		return this.board.switches.find(sw => sw.uid === body?.uid);
	}

	// At small zoom levels the editor can select the designator over the
	// contact. Only a verified child of this page's switch may toggle it.
	async switchForDesignator(id: string) {
		if (!this.board.switches.length)
			return;
		try {
			const label = await eda.sch_PrimitiveAttribute.get(id);
			if (label?.getState_Key() !== 'Designator')
				return;
			const sw = this.switchFor(label.getState_ParentPrimitiveId());
			if (sw && label.getState_Value() === sw.ref)
				return sw;
		}
		catch {
			// Unrelated primitives, such as wires, need not resolve as attributes.
		}
	}

	// The stock SPST label's hit box covers the diagonal blade in Pro
	// 4.1.128. Only move untouched library labels on the verified target,
	// once during conversion. Runtime gestures never edit the drawing.
	async spaceSwitchLabels() {
		const api = eda.sch_PrimitiveAttribute;
		for (const d of this.design.devices) {
			if (d.model !== 'SW')
				continue;
			const pid = this.map.bodies.find(b => b.uid === d.uid)?.body;
			if (!pid)
				continue;
			await this.ensure();
			const label = (await api.getAll(pid)).find(a => a.getState_Key() === 'Designator'
				&& a.getState_ParentPrimitiveId() === pid && a.getState_Value() === d.ref);
			if (!label?.getState_ValueVisible() || label.getState_Rotation() !== 0
				|| label.getState_X() !== d.x - 10 || label.getState_Y() !== d.y + 10) {
				continue;
			}
			await this.ensure();
			const y = d.y + 25;
			await api.modify(id(label), { y });
			check((await api.get(id(label)))?.getState_Y() === y, `${d.ref} 位号仍遮挡触片，请将位号上移后重试`);
		}
	}

	partFor(primitive: string) {
		const uid = this.map.mcu === primitive ? this.board.mcu.uid : this.map.bodies.find(b => b.body === primitive)?.uid;
		return this.board.parts.find(part => part.uid === uid);
	}

	sensorFor(primitive: string) {
		const found = this.map.bodies.find(b => b.body === primitive);
		return this.board.sensors.find(s => s.uid === found?.uid);
	}

	serialFor(primitive: string) {
		const found = this.map.bodies.find(b => b.body === primitive);
		return this.board.parts.find(p => p.uid === found?.uid && isSerialProfile(p.profile));
	}

	mqttFor(primitive: string) {
		const part = this.serialFor(primitive);
		return part?.profile === mqttProfile ? part : undefined;
	}

	async attach(channel: 'A' | 'B', io: number | null) {
		if (this.connected)
			throw new Error('请在停止时操作仪器');
		await this.rebuild();
		this.taps = connect(this.board, this.taps, channel, io);
	}

	contact(data: Record<string, unknown>, currentClosed?: ReadonlySet<string>) {
		if (data.attrInput !== 'Checked' || typeof data.updateValueStr !== 'boolean')
			return;
		const sw = this.contacts.get(String(data.updateCirID));
		if (!sw)
			return;
		const isClosed = currentClosed ? currentClosed.has(sw.uid) : sw.closed;
		if (isClosed === data.updateValueStr)
			return;
		sw.closed = data.updateValueStr;
		return sw.uid;
	}

	syncContact(uid: string, closed: boolean) {
		for (const entry of this.contacts.values()) {
			if (entry.uid === uid)
				entry.closed = closed;
		}
	}

	// Diagnostic reads never replace the live board or its instrument state.
	// This is a local preflight, not a substitute for the client's ERC.
	async preflight() {
		const copy = new NativePage({ ...this.map }, this.source, this.design);
		copy.taps = this.taps.slice();
		const base = { frame: this.map.frame, nativeErc: 'not-run' as const };
		try {
			await copy.rebuild();
			await this.ensure();
			return {
				...base,
				ok: true,
				issues: [],
				parts: copy.board.parts.length,
				wires: copy.board.wires.length,
				analyzer: copy.uniqueRef('analyzer'),
				scope: copy.uniqueRef('scope'),
			};
		}
		catch (e) {
			await this.ensure();
			const issues = e instanceof EmptyValues
				? e.refs.map(ref => ({ code: 'empty-value', ref, property: 'Value' }))
				: [{ code: 'schematic', message: e instanceof Error ? e.message : String(e) }];
			return { ...base, ok: false, issues };
		}
	}

	setLab(data: Awaited<ReturnType<typeof readLabPage>>) {
		Object.assign(this, data);
		this.source = data.board;
		this.map.mcu = data.board.mcu.id;
		this.map.bodies = data.board.parts.filter(p => p !== data.board.mcu).map(p => ({ uid: p.uid, body: p.id }));
		this.sheetVersion = data.sheetVersion;
		this.targetVersion = data.sheetVersion;
	}

	syncStatus(sourceRaw?: { wires: { net: string; line: number[] | number[][] }[] }) {
		if (this.map.direct) {
			return {
				direct: true,
				synced: true,
				sourceChanged: false,
				targetChanged: false,
				conflict: false,
				sheetVersion: this.sheetVersion,
				differences: [] as string[],
			};
		}
		const differences: string[] = [];
		const currentSource = sourceRaw
			? JSON.stringify(sourceRaw.wires.map(w => canonicalWire({ line: Array.isArray(w.line[0]) ? (w.line as number[][]).flat() : w.line as number[], net: w.net })).sort())
			: this.sourceVersion;
		const sourceChanged = !!sourceRaw && currentSource !== this.sourceVersion;
		const targetChanged = !!this.targetVersion && this.targetVersion !== this.map.wireState;
		if (sourceChanged)
			differences.push('源图接线与上次配对记录不一致');
		if (targetChanged)
			differences.push('仿真目标页接线与上次配对记录不一致');
		const conflict = sourceChanged && targetChanged;
		if (conflict)
			differences.push('源图与仿真页同时存在改动，请核对后决定以哪一侧为准');
		return {
			direct: false,
			synced: !sourceChanged && !targetChanged,
			sourceChanged,
			targetChanged,
			conflict,
			sourceVersion: currentSource,
			targetVersion: this.targetVersion || this.map.wireState,
			differences,
		};
	}

	async rebuild() {
		await this.ensure();
		if (this.map.direct) {
			const data = await readLabPage(await parts());
			await this.ensure();
			this.setLab(data);
			return;
		}
		const { map, source } = this;
		const items = await parts();
		checkValues(items);
		const { mapped: actual, devices, wireEnds, tips, grounds } = await instruments(items, new Set([map.mcu, ...map.bodies.map(b => b.body)]));
		const wires = await instrumentWires(map.wires, this.design.wires, wireEnds, grounds);
		this.targetVersion = wireState(wires);
		if (this.targetVersion !== map.wireState) {
			check(wireEnds.length && wires.every((w, i) => matchesMeterLeads(this.design.wires[i], { line: w.getState_Line(), net: w.getState_Net() }, wireEnds)), '目标图接线已变，请重新转换');
		}
		this.sheetVersion = this.targetVersion;
		const observed = await Promise.all(actual.map(async (p) => {
			const pid = id(p);
			const props = p.getState_OtherProperty();
			const uid = pid === map.mcu ? source.mcu.uid : map.bodies.find(b => b.body === pid)?.uid;
			check(uid && props?.CosimUID === uid, '图上器件身份已改变');
			const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
			check(pins?.length, '目标引脚缺失');
			return {
				uid: uid!,
				id: pid,
				ref: p.getState_Designator() || '',
				device: p.getState_Component()?.uuid,
				symbol: p.getState_Symbol()?.uuid,
				model: String(props?.['Sim Model Title']),
				voltage: String(props?.['Voltage[V]']),
				value: String(props?.Value),
				pins: pins!.map(pin => [pin.getState_PinNumber(), pin.getState_PinName(), pin.getState_X(), pin.getState_Y()] as [string, string, number, number]),
			};
		}));
		await this.ensure();
		const board = coordinate(source, this.design.devices, observed, wires.map(w => ({ net: w.getState_Net(), line: w.getState_Line() })));
		for (const tap of this.taps) {
			const current = locate(board, tap.channel, tap.io);
			check(current.net === tap.net && current.pad === tap.pad && current.x === tap.x && current.y === tap.y, '探测端点已改变，请重新转换');
		}
		this.measured = measuredPins(board, tips, grounds);
		this.measuredNets = measuredNetworks(board, tips, grounds);
		if (board.pinSimulation) {
			this.terminals = terminals(board, source);
			this.instruments = bindInstruments(devices, board, this.terminals, grounds);
		}
		this.resistorOrder = observed.filter(p => p.model === 'Resistor').map(p => p.uid);
		this.board = board;
	}

	private async resolveNativeChannels(xml: string) {
		const items = await parts();
		const order = items.map(p => this.map.bodies.find(b => b.body === id(p))?.uid).filter((uid): uid is string => !!uid && this.board.leds.some(p => p.uid === uid));
		check(order.length === this.board.leds.length, '目标页缺少 LED');
		let lights = new Map<string, string>();
		if (order.length) {
			const ledItems = Array.from(xml.matchAll(/<item\s[^>]*itemtype="Led"[^>]*>/g), m => m[0]);
			const parsedLeds = ledItems.map(entry => ({
				cid: entry.match(/CircId="(Led-\d+)"/)?.[1],
				label: channelReference(entry),
			}));
			if (parsedLeds.some(item => item.label !== undefined)) {
				check(parsedLeds.length === order.length, '网表灯体数量与图页不一致');
				const byRef = new Map<string, string>();
				for (const led of this.board.leds) {
					check(led.ref, '图页灯体缺少位号，无法按位号绑定');
					check(!byRef.has(led.ref), `图页灯体位号重复 ${led.ref}`);
					byRef.set(led.ref, led.uid);
				}
				const seenCids = new Set<string>();
				for (const { cid, label } of parsedLeds) {
					check(cid && label, '仿真灯体缺少通道或位号，存在映射冲突');
					check(!seenCids.has(cid!), `网表灯体通道重复 ${cid}`);
					seenCids.add(cid!);
					const uid = byRef.get(label!);
					check(uid, `网表灯体位号 ${label} 与图页不匹配`);
					check(!lights.has(uid!), `网表灯体位号重复映射 ${label}`);
					lights.set(uid!, cid!);
				}
			}
			else {
				lights = channels(xml, order);
			}
		}
		else {
			check((this.board.pinSimulation || this.board.sensors.length || extraParts(this.board).length) && xml, '未识别仿真器件');
		}
		const switches = items.map(p => this.switchFor(id(p))).filter((p): p is NonNullable<typeof p> => !!p);
		const controls = Array.from(xml.matchAll(/<item\s[^>]*itemtype="Switch"[^>]*>/g), m => m[0]);
		check(switches.length === controls.length, '仿真开关与图页不一致');
		const contacts = new Map<string, { uid: string; closed: boolean }>();
		const parsedSwitches = controls.map(entry => ({
			key: entry.match(/CircId="(Switch-\d+)"/)?.[1],
			value: entry.match(/Checked="(true|false)"/)?.[1],
			label: channelReference(entry),
		}));
		if (parsedSwitches.some(item => item.label !== undefined)) {
			const byRef = new Map<string, string>();
			for (const sw of switches) {
				check(sw.ref, '图页开关缺少位号，无法按位号绑定');
				check(!byRef.has(sw.ref), `图页开关位号重复 ${sw.ref}`);
				byRef.set(sw.ref, sw.uid);
			}
			const seenUids = new Set<string>();
			for (const { key, value, label } of parsedSwitches) {
				check(key && value && label, '仿真开关缺少通道、状态或位号，存在映射冲突');
				check(!contacts.has(key!), `网表开关通道重复 ${key}`);
				const uid = byRef.get(label!);
				check(uid, `网表开关位号 ${label} 与图页不匹配`);
				check(!seenUids.has(uid!), `网表开关位号重复映射 ${label}`);
				seenUids.add(uid!);
				contacts.set(key!, { uid: uid!, closed: value === 'true' });
			}
		}
		else {
			for (const [i, sw] of switches.entries()) {
				const { key, value } = parsedSwitches[i];
				if (!key || !value || contacts.has(key))
					throw new Error('仿真开关与图页不一致');
				contacts.set(key, { uid: sw.uid, closed: value === 'true' });
			}
		}
		return { lights, contacts };
	}

	async attachHostNetlist(xml: string) {
		await this.ensure();
		check(this.connected && this.ownsOutput, '当前运行未就绪，无法接入原生通道');
		const { lights, contacts } = await this.resolveNativeChannels(xml);
		check(contacts.size === this.board.switches.length, '仿真开关与图页不一致');
		await this.ensure();
		this.lights = lights;
		this.contacts = contacts;
		this.xml = xml;
		this.followHost = true;
		this.forwardMeters = this.measuredNets.size > 0;
	}

	async start(xml: string) {
		await this.ensure();
		await this.reset();
		await this.rebuild();
		const { lights, contacts } = await this.resolveNativeChannels(xml);
		this.lights = lights;
		this.contacts = contacts;
		this.xml = xml;
		this.connectOutputs();
	}

	// No host XML, output channel IDs or native engine session are needed.
	connectOutputs(runId?: string) {
		this.connected = true;
		if (this.board.pinSimulation && (this.board.parts.some(p => p.model === 'display') || this.board.leds.length || this.board.switches.length)) {
			this.displays = new SheetDisplays(this.map.target, eda.dmt_EditorControl, displayLayout(this.board),
				message => eda.sys_Message.showToastMessage(message, undefined, 5));
			if (runId)
				this.displays.bindRun(runId);
		}
	}

	// Pro 4.1.128 consumes the first click to select an unselected switch.
	// Prepare its real hit target. Never infer an electrical edge from selection.
	async prepareContacts() {
		if (!this.connected || !this.contacts.size)
			return;
		this.switchIds = this.map.bodies.filter(b => this.switchFor(b.body)).map(b => b.body);
		this.selectionChanged = true;
		await this.refreshSelection(true);
	}

	selectionUpdated() {
		if (this.switchIds.length)
			this.selectionChanged = true;
	}

	async refreshSelection(initial = false) {
		if (!this.selectionChanged || !this.ownsOutput || !this.connected)
			return;
		this.selectionChanged = false;
		const ui = eda.sch_SelectControl;
		const ids = await ui.getAllSelectedPrimitives_PrimitiveId();
		if (ids.length && !ids.every(id => this.switchIds.includes(id))) {
			if (!initial && (ids.length !== 1 || !await this.switchForDesignator(ids[0])))
				return;
			if (!await this.active())
				return;
			ui.clearSelected();
		}
		else if (ids.length === this.switchIds.length) {
			return;
		}
		if (this.ownsOutput && await this.active()) {
			this.preselected = await ui.doSelectPrimitives(this.switchIds);
			if (!this.preselected)
				eda.sys_Message.showToastMessage('无法预选开关，请先选中触片再单击');
		}
	}

	async releaseSelection() {
		if (!this.preselected)
			return;
		this.preselected = false;
		this.selectionChanged = false;
		if (!await this.active())
			return;
		const ids = await eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
		if (ids.length && ids.every(id => this.switchIds.includes(id)))
			eda.sch_SelectControl.clearSelected();
	}

	async reset() {
		this.switchIds = [];
		this.selectionChanged = this.preselected = this.forwardMeters = this.followHost = false;
		this.ownsOutput = false;
		this.paused = false;
		this.xml = '';
		this.lights.clear();
		this.contacts.clear();
		this.connected = false;
		this.last = '';
		this.stamp = 0;
		const displays = this.displays;
		this.displays = undefined;
		await displays?.close();
	}

	async renderDisplays(sim: Simulation, force = false, runId?: string, sampleSeq?: number) {
		if (this.displays && this.ownsOutput && this.connected) {
			const nativeLeds = this.followHost && this.lights.size > 0;
			await this.displays.refresh(() => displayReadings(sim), force, runId, sampleSeq, () => componentMarkers(this.board, sim, { leds: !nativeLeds, switches: true }));
		}
	}

	async renderOutputs(sim: Simulation, frame: Frame, runId?: string, sampleSeq?: number) {
		if (!this.ownsOutput || !this.connected || !sim.engine)
			return;
		if (this.displays)
			await this.renderDisplays(sim, this.paused, runId, sampleSeq);
		if (!this.forwardMeters && !this.lights.size)
			return;
		for (const [uid, channel] of this.lights) {
			const sample = sim.engine.lightSamples.get(uid);
			check(sample, '没有对应灯体的求解结果');
			frame[channel] = [sample];
		}
		// The native time readout follows the last sample, even when a lamp
		// holds its brightness. Publish once per completed batch.
		await this.ensure();
		if (!this.ownsOutput || !this.connected)
			return;
		eda.sch_SimulationEngine.pushData('STREAM_DATA' as ESCH_DynamicSimulationEnginePushEventType, JSON.stringify(frame) as unknown as Record<string, unknown>);
	}

	async render(sim?: Simulation) {
		if (!this.connected || !this.lights.size)
			return;
		const values = this.board.leds.map((led) => {
			const channel = this.lights.get(led.uid);
			check(channel, '缺少当前灯体的仿真通道');
			return [channel, String(intensity(sim ? sim.state.currents.get(led.uid)! : 0, led))];
		});
		const state = JSON.stringify(values);
		if (state === this.last)
			return;
		await this.ensure();
		if (!this.connected)
			return;
		this.stamp += 10000000;
		const frame = Object.fromEntries(values.map(([channel, value]) => [channel, [[this.stamp, value]]]));
		// The released SimulIDE extension sends a serialized JSON frame.
		eda.sch_SimulationEngine.pushData('STREAM_DATA' as ESCH_DynamicSimulationEnginePushEventType, JSON.stringify(frame) as unknown as Record<string, unknown>);
		this.last = state;
	}
}

type Kind = 'Component' | 'Wire';
type Track = (kind: Kind, p?: Element) => string;

async function verifyDevice(device: Device, pid: string) {
	const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
	check(pins?.length === device.anchors.length && device.anchors.every(([x, y], i) =>
		pins.some(pin => pin.getState_PinNumber() === String(i + 1) && pin.getState_X() === x && pin.getState_Y() === y)),	`${device.ref} 仿真模型引脚不匹配`);
}

async function insertSymbols(view: NativePage, libraryUuid: string, chips: Map<string, DeviceRef>, track: Track) {
	const { board, map, design } = view;
	const api = eda.sch_PrimitiveComponent;
	for (const d of design.devices) {
		await view.ensure();
		const created = await api.create({ libraryUuid, uuid: body(d.model).uuid }, d.x, d.y, undefined, d.rotation, false, ...simulationFlags);
		check(created, `无法放置 ${d.ref}`);
		const pid = track('Component', created);
		const props = created.getState_OtherProperty();
		check(props?.['Sim Model'] && props['SimulIDE Params'], `${d.ref} 缺少 SimulIDE 模型`);
		const otherProperty: Record<string, string> = { ...props, CosimUID: d.uid };
		if (d.value)
			otherProperty[body(d.model).value!] = d.value;
		await view.ensure();
		const propsForCopy = copyValue(otherProperty, board.parts.find(p => p.uid === d.uid), d.value ?? String(props?.['Sim Model Title'] ?? ''));
		check(await api.modify(pid, { designator: d.ref, otherProperty: propsForCopy }), `无法设置 ${d.ref}`);
		await verifyDevice(d, pid);
		map.bodies.push({ uid: d.uid, body: pid });
		if (body(d.model).supply) {
			for (const attr of await eda.sch_PrimitiveAttribute.getAll(pid)) {
				if (attr.getState_ValueVisible()) {
					await view.ensure();
					await eda.sch_PrimitiveAttribute.modify(id(attr), { valueVisible: false });
				}
			}
		}
	}
	// Preserve the real library symbols. PRV only monitors pin 1. The
	// registered CPU and I2C device run in the extension's Wasm runtime.
	for (const p of originalParts(board)) {
		const chip = chips.get(p.uid)!;
		await view.ensure();
		const placed = await api.create({ libraryUuid: chip.libraryUuid, uuid: chip.uuid }, p.x, p.y, chip.subpart, placementAngle(chip, p.rotation), p.mirror, ...simulationFlags);
		check(placed, `无法放置 ${p.ref}`);
		const pid = track('Component', placed);
		if (p === board.mcu)
			map.mcu = pid;
		else map.bodies.push({ uid: p.uid, body: pid });
		const otherProperty = {
			...placed.getState_OtherProperty(),
			...(p.farads ? { Value: p.props.Value } : {}),
			'CosimUID': p.uid,
			'Cosim Runtime': p.model,
			'Cosim Monitor': p.model === 'OPEN' ? '仅保留 · 开路' : definition(p.profile).pins[0].label,
			...monitorProperties(libraryUuid),
		};
		await view.ensure();
		const propsForCopy = copyValue(otherProperty, p, p.model === 'OPEN' ? undefined : definition(p.profile).match.mpn);
		check(await api.modify(pid, { designator: p.ref, otherProperty: propsForCopy }), `无法绑定 ${p.ref}`);
		await verifyChip(p, pid);
	}
}

async function verifyChip(part: Part, pid: string) {
	const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
	check(pins && (part.physical || pins.length === part.pins.length) && part.pins.every(q => pins.some(pin => pin.getState_PinNumber() === (part.physical?.[q.number] ?? q.number)
		&& pin.getState_X() === q.x && pin.getState_Y() === q.y)), `${part.ref} 引脚与原图不符`);
}

// The editor can enumerate the same source wires in a different order after
// import. plan() numbers virtual power symbols in that order, and map.wires
// pairs each planned wire with a target primitive by index. Recover the old
// order only for a bijection of complete routes (including their net names).
// A real wiring change must still go through the normal guarded update path.
function restorePairOrder(view: NativePage, items: ISCH_PrimitiveComponent[]) {
	const { map, design, source } = view;
	const reject = '仿真页电源或导线映射不唯一，请核对目标页';
	if (map.wires.length && map.wires.length === design.wires.length) {
		const saved = new Map<string, string>(JSON.parse(map.wireState));
		const order = map.wires.map(pid => saved.get(pid));
		const indices = new Map(design.wires.map((wire, i) => [canonicalWire(wire), i]));
		const permutation = order.map(route => route === undefined ? -1 : indices.get(route) ?? -1);
		if (permutation.every(i => i >= 0) && permutation.some((from, i) => from !== i)) {
			check(saved.size === order.length && new Set(permutation).size === order.length, reject);
			const previous = plan({ ...source, wires: permutation.map(i => source.wires[i]) });
			check(previous.wires.every((w, i) => canonicalWire(w) === order[i]), reject);
			Object.assign(design, previous);
		}
	}

	// Never adopt a new identifier from coordinates alone. The saved body,
	// identity, designator and physical placement must all agree. Both callers
	// also verify every numbered pin before reusing the design.
	const used = new Set<string>();
	for (const d of design.devices) {
		if (d.model !== 'G' && d.model !== 'V')
			continue;
		const title = d.model === 'G' ? 'Ground' : 'Rail';
		const matches = items.filter(item => item.getState_X() === d.x && item.getState_Y() === d.y
			&& item.getState_OtherProperty()?.['Sim Model Title'] === title);
		const [item] = matches;
		const props = item?.getState_OtherProperty();
		check(matches.length === 1 && !used.has(id(item)), reject);
		const links = map.bodies.filter(b => b.uid === d.uid || b.body === id(item));
		check(links.length === 1 && links[0].uid === d.uid && links[0].body === id(item)
			&& props?.CosimUID === d.uid && item.getState_Designator() === d.ref
			&& (d.model === 'G' || props['Voltage[V]'] === d.value)
			// Placement angles are clockwise, getState_Rotation reads counterclockwise.
			&& item.getState_Rotation() === (360 - d.rotation) % 360
			&& !item.getState_Mirror?.(), `${d.ref} 目标电源符号、方向或位置已更改`);
		used.add(id(item));
	}
}

// Reopening a paired sheet must check even unconnected physical pins, but
// must never call the conversion path that may repair or replace symbols.
export async function verifyPairAnchors(view: NativePage, items: ISCH_PrimitiveComponent[]) {
	const { source, map, design, raw } = view;
	const originals = originalParts(source);
	if (!raw || map.bodies.length + 1 !== originals.length + design.devices.length)
		throw new Error('仿真页器件集合已变');
	restorePairOrder(view, items);
	const bodies = new Map(map.bodies.map(b => [b.uid, b.body]));
	for (const part of [...originals, ...design.devices]) {
		const pid = part === source.mcu ? map.mcu : bodies.get(part.uid);
		const item = items.find(p => id(p) === pid);
		const props = item?.getState_OtherProperty();
		if (!pid || !item || props?.CosimUID !== part.uid || item.getState_Designator() !== part.ref
			|| item.getState_X() !== part.x || item.getState_Y() !== part.y) {
			throw new Error(`${part.ref} 仿真器件或位置已变`);
		}
		if ('anchors' in part) {
			await verifyDevice(part, pid);
		}
		else {
			const symbol = raw.symbols.find(s => s.uid === part.uid);
			if (!symbol || props['Cosim Runtime'] !== part.model)
				throw new Error(`${part.ref} 仿真模型已变`);
			await verifyChip({ ...part, pins: symbol.pins, physical: undefined }, pid);
		}
	}
}

// The 4.1 editor rejects individual component property values longer than 255 characters.
export function pack(mapping: object) {
	const data = JSON.stringify(mapping);
	const pieces = data.match(/[\s\S]{1,210}/g)!;
	return Object.fromEntries([[key, String(pieces.length)], ...pieces.map((value, i) => [`${key}_${i}`, value])]);
}

export function unpack(props: Record<string, unknown>) {
	const size = Number(props[key]);
	check(Number.isInteger(size) && size > 0 && size <= 512, '目标页索引无效');
	const encoded = Array.from({ length: size }, (_, i) => props[`${key}_${i}`]);
	check(encoded.every(s => typeof s === 'string' && s.length > 0), '目标页器件映射不完整');
	return JSON.parse(encoded.join('')) as Mapping;
}

async function writeMap(view: NativePage) {
	const { map, board } = view;
	const api = eda.sch_PrimitiveComponent;
	const packed = pack(map);
	check(Number(packed[key]) <= 512, '图页的器件映射超出保存上限');
	const undo: (() => Promise<void>)[] = [];
	try {
		// The primary stores the page index. Write it last, after any other
		// changed processor labels. No MCU binary is stored on the page.
		for (const { part } of [...board.controllers].reverse()) {
			await view.ensure();
			const primary = part.uid === board.mcu.uid;
			const pid = primary ? map.mcu : map.bodies.find(b => b.uid === part.uid)?.body;
			check(pid, '主控缺失');
			const old = (await api.get(pid))?.getState_OtherProperty();
			if (!old || old.CosimUID !== part.uid)
				throw new Error('主控实例已改变');
			if (!primary && old['Cosim Runtime'] === part.model)
				continue;
			const next = { ...old, 'Cosim Runtime': part.model, ...(primary ? packed : {}) };
			await view.ensure();
			check(await api.modify(pid, { otherProperty: next }), '无法保存仿真图映射');
			undo.push(async () => {
				await view.ensure();
				check(await api.modify(pid, { otherProperty: old }), '恢复仿真图映射失败');
			});
			const actual = (await api.get(pid))?.getState_OtherProperty();
			check(actual?.['Cosim Runtime'] === part.model && (!primary || JSON.stringify(unpack(actual)) === JSON.stringify(map)), '器件索引回读失败');
		}
	}
	catch (error) {
		for (const restore of undo.reverse())
			await restore();
		throw error;
	}
}

async function syncWires(view: NativePage, track: Track, tips: string[], grounds: Set<string>) {
	const { map, design: board } = view;
	const api = eda.sch_PrimitiveWire;
	const existing = map.wires.length ? await instrumentWires(map.wires, board.wires, tips, grounds) : [];
	check(existing?.length === map.wires.length, '目标图缺少原有导线');
	const before = new Map(existing.map(w => [id(w), w]));
	const observedState = wireState(existing);
	if (observedState !== map.wireState) {
		const baseline = JSON.stringify(board.wires.map((wire, i) => [map.wires[i], canonicalWire(wire)]).sort());
		check(tips.length && baseline === map.wireState && board.wires.every((wire, i) => {
			const actual = existing[i];
			return actual && matchesMeterLeads(wire, { line: actual.getState_Line(), net: actual.getState_Net() }, tips);
		}), '目标图接线已被修改，停止覆盖');
		// Session guard only. Persisting the probe branch would turn it into
		// writable source wiring during the next conversion.
		map.wireState = observedState;
		return;
	}
	const changed: ISCH_PrimitiveWire[] = [];
	try {
		for (const [i, w] of board.wires.entries()) {
			const points = routes(w);
			const old = before.get(map.wires[i]);
			if (old && readWire(old) === canonicalWire(w))
				continue;
			await view.ensure();
			if (old) {
				changed.push(old);
				check(await api.modify(id(old), { line: points, net: w.net }), '导线更新失败');
			}
			else {
				map.wires.push(track('Wire', await api.create(points, w.net || undefined)));
			}
		}
		if (map.wires.length > board.wires.length) {
			await view.ensure();
			check(await api.delete(map.wires.slice(board.wires.length)), '旧导线清理失败');
			map.wires.length = board.wires.length;
		}
		const after = map.wires.length ? await api.get(map.wires) : [];
		check(after.length === board.wires.length && board.wires.every((w, i) => {
			const item = after.find(p => id(p) === map.wires[i]);
			return item && readWire(item) === canonicalWire(w);
		}), '导线回读与原图不一致');
		const state = wireState(after);
		if (state !== map.wireState || !existing.length) {
			map.wireState = state;
			await writeMap(view);
		}
	}
	catch (error) {
		for (const old of changed) {
			await view.ensure();
			await api.modify(id(old), { net: old.getState_Net(), line: routes({ line: old.getState_Line(), net: old.getState_Net() }) });
		}
		throw error;
	}
}

const newTarget = '请在本工程打开与本原图配对的仿真页，或新建一张空白 SimulIDE 页，再回到原图执行「更新/转换到仿真」。';
const occupied = `已打开的仿真页属于其他实验或已有内容，未覆盖。${newTarget}`;
const changedTarget = '仿真页的图框或配对信息已变，未写入。请核对目标页，回到原图重试。';

// Never close or save a tab to disambiguate it. Only consider verified blank
// pages if the current source has no open target.
type Pair = Pick<Mapping, 'source' | 'project' | 'target'>;
export function mappedTarget(page: Doc, mappings: Pair[], blanks: string[] = []) {
	const matches = mappings.filter(m => m.source === page.uuid && m.project === page.parentProjectUuid);
	check(matches.length <= 1, '有多张仿真页与本原图配对。请只保留一张配对页打开，再回到原图转换。');
	if (matches.length)
		return matches[0].target;
	check(blanks.length, occupied);
	check(blanks.length === 1, '本工程打开了多张空白 SimulIDE 页。请只保留一张空白页打开，再回到原图转换。');
	return blanks[0];
}

export async function emptyDrawing(frame: string) {
	if (await extras())
		return false;
	const [circles, polygons, texts, wires, attrs] = await Promise.all([
		eda.sch_PrimitiveCircle.getAll(),
		eda.sch_PrimitivePolygon.getAll(),
		eda.sch_PrimitiveText.getAll(),
		eda.sch_PrimitiveWire.getAll(),
		eda.sch_PrimitiveAttribute.getAll(),
	]);
	// In Pro 4.1 a SimulIDE wire may be absent from getAll() while its
	// Relevance attribute still exists. Never write over such a page.
	return !circles.length && !polygons.length && !texts.length && !wires.length
		&& !attrs.some(a => a.getState_Key() === 'Relevance' && a.getState_ParentPrimitiveId() !== frame);
}

// Exported templates store a document pair without a workstation project ID.
// Only an explicit export can adopt the current project. Ordinary stale maps
// still fail. The source, target, sheet frame, layout and wiring must match.
function importedPair(map: Mapping, page: Doc, target: string) {
	if (map.project === '@portable' && map.source === page.uuid && page.parentProjectUuid
		&& !map.target.includes('@') && target === `${map.target}@${page.parentProjectUuid}`)
		return { ...map, target, project: page.parentProjectUuid };
	return map;
}

async function inspectTarget(page: Doc, target: string) {
	check(await eda.dmt_EditorControl.activateDocument(target), '无法激活仿真页');
	await sleep(500);
	const info = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	// Some SimulIDE builds return no document metadata. Still require the
	// current project, unique sheet frame and (if present) exact binding.
	check((info?.documentType ?? 9) === 9 && (!info?.tabId || info.tabId === target)
		&& (await eda.dmt_Project.getCurrentProjectInfo())?.uuid === page.parentProjectUuid, '未切换到本工程的目标仿真页，请回到原图重试');
	const all = await eda.sch_PrimitiveComponent.getAll();
	const frame = frameId(all);
	const existing = await parts();
	const bindings = existing.filter(p => p.getState_OtherProperty()?.[key]);
	check(bindings.length <= 1, '同一仿真页存在重复配对，请核对图中主控后再转换');
	const saved = bindings.at(0);
	const map = saved && importedPair(unpack(saved.getState_OtherProperty()!), page, target);
	if (saved)
		check(map?.target === target && map.frame === frame && map.project === page.parentProjectUuid && map.source, changedTarget);
	const blank = !existing.length && all.length === 1 && await emptyDrawing(frame);
	const draft = existing.length > 0 && existing.every((p) => {
		const props = p.getState_OtherProperty();
		return props?.CosimDraft === page.uuid && props.CosimDraftFrame === frame && props.CosimDraftTarget === target;
	});
	return { frame, existing, saved, map, blank, draft };
}

async function findTarget(page: Doc, candidates: IDMT_EditorTabItem[]) {
	const editor = eda.dmt_EditorControl;
	check(candidates.length, newTarget);
	if (candidates.length === 1)
		return { target: candidates[0].tabId };
	const mappings: Pair[] = [];
	const blanks: string[] = [];
	const inspected = new Map<string, { frame: string; paired: boolean }>();
	try {
		for (const tab of candidates) {
			const { frame, map, blank, draft } = await inspectTarget(page, tab.tabId);
			inspected.set(tab.tabId, { frame, paired: !!map || draft });
			if (map)
				mappings.push(map);
			else if (draft)
				mappings.push({ source: page.uuid, project: page.parentProjectUuid!, target: tab.tabId });
			else if (blank)
				blanks.push(tab.tabId);
		}
		const target = mappedTarget(page, mappings, blanks);
		return { target, expected: inspected.get(target) };
	}
	finally {
		check(await editor.activateDocument(page.tabId), '无法返回原理图');
		await sleep(500);
	}
}

export async function transferPage(page: Doc, simulation: PageSimulation = false, manual = false, reviewed?: { source: Source; choices: Choices }) {
	check(page.parentProjectUuid, '请打开已保存的工程');
	const editor = eda.dmt_EditorControl;
	const candidates = tabs(await editor.getSplitScreenTree()).filter(t => t.documentType === 9 && t.tabId.endsWith(`@${page.parentProjectUuid}`));
	const { target, expected } = await findTarget(page, candidates);
	check((await readPage()).tabId === page.tabId, '请回原图重新转换');
	const raw = await captureSource(page);
	if (reviewed) {
		const signature = (input: Source) => JSON.stringify([input.components, input.symbols, input.wires, [...input.devices]]);
		check(signature(raw) === signature(reviewed.source), '原理图已修改，请重新执行转换并核对引脚');
	}
	const token = await sheet();
	const inspected = await inspectTarget(page, target);
	const { frame, map: prior, blank, draft } = inspected;
	check(frame !== token, '未切换到仿真页');
	check(!expected || (expected.frame === frame && expected.paired === (!!prior || draft)), changedTarget);
	check(prior ? prior.source === page.uuid : blank || draft, occupied);
	const rows = bindingState(raw).rows;
	const needsChoice = rows.some(r => r.origin === 'unbound');
	if (reviewed && !draft) {
		const board = compileBindings(raw, reviewed.choices);
		// This is a transfer from the source. Unlike editing bindings on
		// the target, it must synchronise changed wires as well.
		const view = await materialize(page, target, raw, await prepare(raw, board, simulation, !prior), inspected, reviewed.choices);
		if (prior && JSON.stringify(prior.bindings) !== JSON.stringify(reviewed.choices))
			await writeMap(view);
		return view;
	}
	if (!prior && (draft || manual || needsChoice)) {
		const pending = new Draft(raw, page.parentProjectUuid, page.uuid, target, frame);
		await pending.show();
		if (reviewed)
			return applyBindings(page, pending, compileBindings(raw, reviewed.choices), reviewed.choices, simulation);
		return pending;
	}
	const catalogue = rows.some(row => row.origin === 'auto' && catalogueBinding(raw.components[row.uid]));
	const bindings = prior?.bindings ?? (catalogue ? Object.fromEntries(rows.map(r => [r.uid, r.choice!])) : undefined);
	const board = bindings ? compileBindings(raw, bindings) : convert(raw.symbols, raw.components, raw.wires);
	return materialize(page, target, raw, await prepare(raw, board, simulation, !prior), inspected, bindings);
}

// Apply to the exact sheet shown in the mapping window, never a fresh
// candidate. No re-reading from catalogue names can override a manual pin.
export async function applyBindings(page: Doc, current: Draft | NativePage, board: Board, choices: Choices, simulation: PageSimulation) {
	const pending = current instanceof Draft ? current : undefined;
	const raw = current.raw!;
	const { target, frame } = current instanceof Draft ? current : current.map;
	check(await current.active(), '请回到绑定中的仿真页');
	const prepared = await prepare(raw, board, simulation, !!pending);
	check(await current.active(), '绑定期间已切页');
	const existing = await parts();
	const saved = existing.find(p => p.getState_OtherProperty()?.[key]);
	const map = saved && importedPair(unpack(saved.getState_OtherProperty()!), page, target);
	check(pending
		? !saved
		: map?.frame === frame && map.target === target && map.source === page.uuid
			&& map.project === page.parentProjectUuid, changedTarget);
	if (current instanceof NativePage)
		check(map?.mcu === current.map.mcu && JSON.stringify(map.bindings) === JSON.stringify(current.map.bindings), '图上绑定已变化，请重新打开仿真页');
	if (pending)
		await pending.withdraw();
	try {
		const result = await materialize(page, target, raw, prepared, { frame, existing, saved, map }, choices, !!saved);
		if (saved)
			await writeMap(result);
		return result;
	}
	catch (error) {
		if (pending && await pending.active())
			await pending.show();
		throw error;
	}
}

async function materialize(page: Doc, target: string, raw: Source, prepared: Awaited<ReturnType<typeof prepare>>,	{ frame, existing, saved, map: prior }: Pick<Awaited<ReturnType<typeof inspectTarget>>, 'frame' | 'existing' | 'saved' | 'map'>, bindings?: Choices, bindingOnly = false) {
	const { board, design, library, chips } = prepared;
	const signature = layout(board, raw);
	if (prior)
		check(typeof prior.layout === 'string' && Array.isArray(prior.wires) && Array.isArray(prior.bodies), '器件或布局已改变，请使用新的空白仿真页');
	const map: Mapping = prior
		? { ...prior, wires: prior.wires.slice() }
		: {
				source: page.uuid,
				target,
				project: page.parentProjectUuid!,
				frame,
				layout: signature,
				mcu: '',
				bodies: [],
				wires: [],
				wireState: '[]',
			};
	if (bindings)
		map.bindings = bindings;
	const view = new NativePage(map, board, design);
	view.raw = raw;
	await view.ensure();
	let tips: string[] = [];
	let grounds = new Set<string>();
	const created: [Kind, string][] = [];
	const track: Track = (kind, element) => {
		check(element, `无法放置 ${kind}`);
		created.push([kind, id(element)]);
		return id(element);
	};
	try {
		if (!saved) {
			check(!(await parts()).length && await emptyDrawing(frame), changedTarget);
			await insertSymbols(view, library, chips, track);
		}
		else {
			// A v0.9 map described the previous logical pins. Rebuild THAT
			// binding against the source before migrating. Never trust just
			// the UID, nor compare a new architecture to an old pin list.
			if (!map.layout.startsWith('physical1:')) {
				const previous = prior?.bindings ? compileBindings(raw, prior.bindings) : convert(raw.symbols, raw.components, raw.wires);
				check(map.layout === legacyLayout(previous), '器件或布局已改变，请使用新的空白仿真页');
				map.layout = layout(previous, raw);
			}
			check(map.layout === signature && id(saved) === map.mcu, '器件或布局已改变，请使用新的空白仿真页');
			const { mapped, wireEnds: ends, grounds: references } = await instruments(existing, new Set([map.mcu, ...map.bodies.map(b => b.body)]));
			tips = ends;
			grounds = references;
			const supplies = mapped.flatMap((item) => {
				const props = item.getState_OtherProperty();
				const model = props?.['Sim Model Title'];
				const ref = item.getState_Designator() ?? '';
				const uid = props?.CosimUID;
				return (model === 'Ground' || model === 'Rail') && uid === `@${ref}`
					&& map.bodies.some(b => b.uid === uid && b.body === id(item))
					? [{ uid, model, ref, x: item.getState_X(), y: item.getState_Y() }]
					: [];
			});
			design.devices = savedSupplies(design.devices, supplies);
			// Keep source and planned wire indices aligned until restorePairOrder
			// replays the original routes and regenerates their numbered supplies.
			check(mapped.length === design.devices.length + originalParts(board).length && map.bodies.length === design.devices.length + originalParts(board).length - 1, '目标页器件已改变');
			restorePairOrder(view, mapped);
			for (const { part } of board.controllers) {
				const pid = part === board.mcu ? map.mcu : map.bodies.find(b => b.uid === part.uid)?.body;
				check(pid, '主控实例已改变');
				const symbol = raw.symbols.find(s => s.uid === part.uid)!;
				await verifyChip({ ...part, pins: symbol.pins, physical: undefined }, pid);
			}
			for (const sensor of originalParts(board).slice(1)) {
				const pid = map.bodies.find(b => b.uid === sensor.uid)?.body;
				const symbol = existing.find(s => id(s) === pid);
				check(pid && symbol?.getState_Designator() === sensor.ref && symbol.getState_OtherProperty()?.CosimUID === sensor.uid && (board.controllers.some(c => c.part.uid === sensor.uid) || symbol.getState_OtherProperty()?.['Cosim Runtime'] === sensor.model), '目标原器件已更换');
				await verifyChip(sensor, pid!);
			}
			for (const d of design.devices) {
				const symbol = existing.find(s => s.getState_OtherProperty()?.CosimUID === d.uid);
				check(symbol && symbol.getState_Designator() === d.ref && symbol.getState_X() === d.x && symbol.getState_Y() === d.y
					&& map.bodies.some(b => b.uid === d.uid && b.body === id(symbol)), `${d.ref} 目标符号或位置已更改`);
				await verifyDevice(d, id(symbol!));
			}
		}
		// A binding operation must never create, move or delete wires.
		// rebuild() still reads every wire, terminal and instrument.
		if (!bindingOnly)
			await syncWires(view, track, tips, grounds);
		if (!saved && !design.wires.length)
			await writeMap(view);
		if (saved && !bindingOnly)
			await restoreAnalyzerValue(existing, () => view.ensure());
		await view.rebuild();
		if (saved && !bindingOnly) {
			const ids = new Set([map.mcu, ...map.bodies.map(b => b.body)]);
			await restoreSimulationSymbols(existing.filter(s => ids.has(id(s))), () => view.ensure());
		}
		return view;
	}
	catch (error) {
		for (const kind of ['Wire', 'Component'] as const) {
			const ids = created.filter(([k]) => k === kind).map(([, value]) => value);
			if (ids.length && await view.active())
				await eda[`sch_Primitive${kind}` as 'sch_PrimitiveComponent'].delete(ids);
		}
		throw error;
	}
}
