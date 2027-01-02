import type { ExampleId, Placement } from './example-placement.ts';
import type { CatalogPart } from './lab-parts.ts';
import { examplePlacement } from './example-placement.ts';
import { canonicalWire, routes as wireRoutes } from './instrument-wires.ts';
import { lab } from './instrument-library.ts';
import { computeSheetVersion, readLabWires, summarizeConnections } from './lab-network.ts';
import { labC3, labMqtt, labParts, labSht } from './lab-parts.ts';
import { openSourceSimulation } from './schematic-page.ts';
import { readPage } from './sheet.ts';
import { sourceActive } from './source-simulation.ts';
import { body, serialPins } from './registry.ts';
import { copyValue } from './simulation-values.ts';

async function directContext() {
	const page = await readPage();
	if (!page.parentProjectUuid || !await sourceActive(page)) throw Error('请核对原理图所属工程');
	const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
	const parent = pages.find(p => p.uuid === page.uuid)?.parentSchematicUuid;
	if (!parent || pages.filter(p => p.parentSchematicUuid === parent).length !== 1)
		throw Error('仅支持单页普通原理图');
	const items = await eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType, false);
	return { page, items, project: page.parentProjectUuid, frame: page.uuid };
}

async function emptyDrawing() {
	const [parts, ...graphics] = await Promise.all([
		eda.sch_PrimitiveComponent.getAll(), eda.sch_PrimitiveArc.getAll(), eda.sch_PrimitiveRectangle.getAll(),
		eda.sch_PrimitiveObject.getAll(), eda.sch_PrimitiveBus.getAll(), eda.sch_PrimitiveCircle.getAll(),
		eda.sch_PrimitivePolygon.getAll(), eda.sch_PrimitiveText.getAll(), eda.sch_PrimitiveWire.getAll(),
	]);
	return parts.every(p => p.getState_ComponentType() === 'sheet') && graphics.every(g => !g.length);
}

// A placement recipe only. No graph or solved values from this file are
// ever passed to the runtime. Students may change any wire after placement.
const elements: Placement[] = [
	['U1', labC3, 390, 430],
	['TH1', labSht, 800, 455],
	['R1', 'R', 550, 560, 270, '10000Ω'],
	['R2', 'R', 640, 560, 270, '10000Ω'],
	['R3', 'R', 590, 350, 0, '330Ω'],
	['LED1', 'LED', 715, 350],
	['V1', 'V', 250, 510, 0, '3.3V'],
	['V2', 'V', 250, 490, 0, '3.3V'],
	['V3', 'V', 560, 635, 180, '3.3V'],
	['V4', 'V', 650, 635, 180, '3.3V'],
	['V5', 'V', 950, 490, 180, '3.3V'],
	['GND1', 'G', 240, 350],
	['GND2', 'G', 285, 330],
	['GND3', 'G', 685, 430],
	['GND4', 'G', 935, 430],
	['GND5', 'G', 800, 350],
];

type Location = [number, number];
type Route = [string, string, string];
const routes: Route[] = [
	['3V3', 'V1.1', 'U1.1'],
	['3V3', 'V2.1', 'U1.2'],
	['GND', 'U1.9', 'GND1.1'],
	['GND', 'U1.19', 'GND2.1'],
	['3V3', 'V5.1', 'TH1.5'],
	['GND', 'TH1.2', 'GND3.1'],
	['GND', 'TH1.8', 'GND4.1'],
	['LED_OUT', 'U1.6', 'R3.1'],
	['LED_A', 'R3.2', 'LED1.1'],
	['GND', 'LED1.2', 'GND5.1'],
];

const serialElements: Placement[] = [
	['MQ1', labMqtt, 670, 225],
	['V6', 'V', 825, 230, 180, '3.3V'],
	['GND6', 'G', 815, 210],
];

export async function placeExample(project: string, frame: string, id: ExampleId) {
	return place(project, frame, false, await examplePlacement(id));
}

export async function placeThermal(project: string, frame: string, mqtt = false) {
	return place(project, frame, mqtt);
}

async function place(project: string, frame: string, mqtt: boolean, layout?: Awaited<ReturnType<typeof examplePlacement>>) {
	const api = eda.sch_PrimitiveComponent;
	const wire = eda.sch_PrimitiveWire;
	const system = await eda.lib_LibrariesList.getSystemLibraryUuid();
	const library = await lab.install();
	if (!library || !system)
		throw new Error('请先确认 Prelude 库和系统器件库已加载');
	const context = await directContext();
	// Bind each write to the original project, document and editor tab.
	if (!project || !frame || context.project !== project || context.frame !== frame)
		throw new Error('当前工程或图页已切换，请在目标普通原理图重新选择示例');
	if (context.items.length || !await emptyDrawing() || (await readLabWires()).size)
		throw new Error('请新建一张空白普通原理图，不覆盖已有内容');
	const ensure = async () => {
		if (!await sourceActive(context.page))
			throw new Error('放置期间已切页，请回到原测试页检查');
	};
	const created: string[] = [];
	const wires: string[] = [];
	const pins = new Map<string, Location>();
	function at(pin: string) {
		const point = pins.get(pin);
		if (!point)
			throw new Error(`未读到引脚 ${pin}`);
		return point;
	}
	try {
		for (const [ref, spec, x, y, rotation = 0, value] of layout?.parts ?? (mqtt ? [...elements, ...serialElements] : elements)) {
			const local = typeof spec !== 'string';
			await ensure();
			const placed = await api.create(local
				? { libraryUuid: library, uuid: spec.deviceId }
				: { libraryUuid: system, uuid: body(spec).uuid }, x, y, undefined, rotation, false, false, false);
			if (!placed)
				throw new Error(`器件库放置失败 ${ref}`);
			const id = placed.getState_PrimitiveId();
			created.push(id);
			const props = { ...placed.getState_OtherProperty(), ...(local ? spec.attributes(system) : {}) };
			if (!local && value)
				props[body(spec).value!] = value;
			const otherProperty = copyValue(props, undefined, value ?? String(props['Sim Model Title'] ?? ''));
			await ensure();
			if (!await api.modify(id, { designator: ref, otherProperty }))
				throw new Error(`无法设置器件 ${ref}`);
			const pads = await api.getAllPinsByPrimitiveId(id) ?? [];
			const expected = layout?.expectedPins.get(ref);
			if (expected && (pads.length !== expected.length || expected.some(pin => !pads.some(p =>
				(spec === 'R' || String(p.getState_PinNumber()) === pin.number) && p.getState_X() === pin.x && p.getState_Y() === pin.y))))
				throw new Error(`${ref} 实际引脚位置与示例不符，已停止接线`);
			for (const p of pads)
				pins.set(`${ref}.${p.getState_PinNumber()}`, [p.getState_X(), p.getState_Y()]);
		}
		async function connect(net: string, segments: number[][]) {
			if (segments.some(([x, y, a, b]) => x !== a && y !== b))
				throw new Error(`${net} 引脚位置与器件库不符`);
			await ensure();
			const instance = await wire.create(segments, net || undefined);
			if (!instance)
				throw new Error(`${net} 接线失败`);
			wires.push(instance.getState_PrimitiveId());
		}
		if (layout) {
			for (const { net, line } of layout.routes)
				await connect(net, line);
		}
		else {
			for (const [net, a, b] of routes)
				await connect(net, [[...at(a), ...at(b)]]);
			for (const [net, driver, pad, resistor, supply] of [['SDA', 'U1.4', 'TH1.1', 'R1', 'V3.1'], ['SCL', 'U1.5', 'TH1.4', 'R2', 'V4.1']]) {
				// A rotated system resistor can number the bottom terminal 1.
				// Wiring through its opposite pad would short the bus to 3V3.
				const [top, bottom] = [at(`${resistor}.1`), at(`${resistor}.2`)].sort((a, b) => b[1] - a[1]);
				if (top[0] !== bottom[0] || top[1] <= bottom[1] || at(supply)[1] <= top[1] || bottom[1] <= at(driver)[1])
					throw new Error(`${resistor} 端点未处于电源与 ${net} 之间`);
				const joint = [bottom[0], at(driver)[1]];
				await connect('3V3', [[...at(supply), ...top]]);
				await connect(net, [[...at(driver), ...joint], [...joint, ...at(pad)], [...bottom, ...joint]]);
			}
			if (mqtt) {
				await connect('3V3', [[...at('MQ1.1'), ...at('V6.1')]]);
				await connect('GND', [[...at('MQ1.2'), ...at('GND6.1')]]);
				for (const [net, driver, pad, bend] of [['MCU_TX', 'U1.3', 'MQ1.3', 495], ['MCU_RX', 'U1.15', 'MQ1.4', 180]] as const) {
					const [x, y] = at(driver);
					const [endX, endY] = at(pad);
					await connect(net, [[x, y, bend, y], [bend, y, bend, endY], [bend, endY, endX, endY]]);
				}
			}
		}
		await ensure();
		const view = await openSourceSimulation(context.page);
		const { board } = view;
		const expected = layout?.expected ?? (mqtt ? 7 : 6);
		if (mqtt) {
			const part = board.parts.find(p => p.ref === 'MQ1' && p.profile === labMqtt.model);
			const ports = part && serialPins(part);
			if (!ports || ports.rx !== board.gpio.get(4) || ports.tx !== board.gpio.get(3))
				throw new Error('串口回读与 IO4 → RX、IO3 ← TX 不一致');
		}
		// Native labels may merge many drawn wires into a single electrical net.
		const drawn = await readLabWires();
		const found = wires.filter(id => drawn.has(id)).length;
		const count = board.parts.length + view.instruments.length;
		if (count !== expected || found !== wires.length || drawn.size !== wires.length)
			throw new Error(`示例回读为 ${count}/${expected} 个器件和仪器、${found}/${wires.length} 条原始导线，请检查器件与接线`);
		if (layout) {
			for (const [i, route] of layout.routes.entries()) {
				const actual = drawn.get(wires[i])!;
				// The editor may assign its own name to an unlabeled wire.
				const net = route.net ? actual.getState_Net() : '';
				if (canonicalWire({ line: actual.getState_Line(), net }) !== canonicalWire(route))
					throw new Error(`示例导线 ${route.net || i + 1} 回读不一致`);
			}
			return view;
		}
		for (const [ref, gpio] of [['R1', 5], ['R2', 6]] as const) {
			const net = board.gpio.get(gpio);
			const pull = board.resistors.find(p => p.ref === ref);
			const sensor = board.sensors.find(p => p.ref === 'TH1');
			const dataPin = gpio === 5 ? 1 : 4;
			if (!net || net.startsWith('\0') || net === '3V3' || net === 'GND' || sensor?.nets[dataPin] !== net
				|| board.gpio.get(5) === board.gpio.get(6) || !pull?.nets.includes('3V3') || !pull.nets.includes(net))
				throw new Error(`${ref} 未正确上拉 GPIO${gpio}`);
		}
		return view;
	}
	catch (e) {
		// Only remove this attempt's ids, and only on the same original sheet.
		await ensure();
		if (wires.length && !await wire.delete(wires))
			throw new Error(`请检查未能撤回的接线 · ${String(e)}`);
		await ensure();
		if (created.length && !await api.delete(created))
			throw new Error(`请检查未能撤回的器件 · ${String(e)}`);
		throw e;
	}
}

export type SheetOp
	= | { op: 'place'; model: string; ref: string; x: number; y: number; rotation?: number; value?: string }
		| { op: 'remove'; ref: string }
		| { op: 'wire'; from: string; to: string; net?: string; waypoints?: [number, number][] }
		| { op: 'unwire'; wireId?: string; from?: string; to?: string; net?: string }
		| { op: 'set_value'; ref: string; value: string };

export class SheetVersionMismatch extends Error {
	readonly code = 'sheet_version_mismatch';
	readonly expected: string;
	readonly actual: string;
	constructor(expected: string, actual: string) {
		super(`图纸版本已变化（期望 ${expected}，当前 ${actual}），请重新预览后再应用`);
		this.expected = expected;
		this.actual = actual;
	}
}

const standardModels = new Set(['R', 'LED', 'SW', 'V', 'G']);

function resolvePartSpec(model: string): CatalogPart | 'R' | 'LED' | 'SW' | 'V' | 'G' | undefined {
	if (standardModels.has(model))
		return model as 'R' | 'LED' | 'SW' | 'V' | 'G';
	return labParts.find(p => p.model === model || p.name === model);
}

function parseEndpoint(endpoint: string): { ref: string; pin: string } {
	const match = /^([^.\s]+)\.([^.\s]+)$/.exec(endpoint.trim());
	if (!match)
		throw new Error(`无效端点格式 ${endpoint}，应为 位号.脚号`);
	return { ref: match[1], pin: match[2] };
}

function buildManhattan(points: Location[]): number[][] {
	const segments: number[][] = [];
	for (let i = 0; i < points.length - 1; i++) {
		const [x1, y1] = points[i];
		const [x2, y2] = points[i + 1];
		if (x1 === x2 && y1 === y2)
			continue;
		if (x1 === x2 || y1 === y2)
			segments.push([x1, y1, x2, y2]);
		else
			segments.push([x1, y1, x2, y1], [x2, y1, x2, y2]);
	}
	if (!segments.length)
		throw new Error('接线两端坐标重合，未生成有效线段');
	return segments;
}

function wireTouches(line: number[] | number[][], point: Location) {
	return wireRoutes({ line }).some(([x1, y1, x2, y2]) => (x1 === point[0] && y1 === point[1]) || (x2 === point[0] && y2 === point[1]));
}

// Only remove parts that can be recreated from the exact original device.
// A BOM / PCB part or a custom symbol may carry data we cannot restore.
function restorable(item: ISCH_PrimitiveComponent) {
	if (item.getState_AddIntoBom?.() !== false || item.getState_AddIntoPcb?.() !== false) return;
	const id = item.getState_Component?.()?.uuid;
	if (!id) return;
	return labParts.find(p => p.deviceId === id)
		?? (['R', 'LED', 'SW', 'V', 'G'] as const).find(key => body(key).uuid === id);
}

async function readSheetSnapshot() {
	const api = eda.sch_PrimitiveComponent;
	const context = await directContext();
	const all = await api.getAll();
	const nonWires = new Set(all.map(p => p.getState_PrimitiveId()));
	const wires = await readLabWires(nonWires);
	const flags = all.filter(p => p.getState_ComponentType() === 'netflag')
		.map(p => ({ x: p.getState_X(), y: p.getState_Y(), name: p.getState_Net() ?? '' }));
	const byRef = new Map<string, ISCH_PrimitiveComponent>();
	const pinsByEndpoint = new Map<string, Location>();
	const versionParts: Parameters<typeof computeSheetVersion>[0] = [];
	for (const item of context.items) {
		const id = item.getState_PrimitiveId();
		const ref = item.getState_Designator() || '';
		const props = item.getState_OtherProperty() ?? {};
		if (ref && byRef.has(ref)) throw Error(`位号 ${ref} 重复，无法安全编辑`);
		if (ref)
			byRef.set(ref, item);
		const pads = await api.getAllPinsByPrimitiveId(id) ?? [];
		for (const p of pads)
			pinsByEndpoint.set(`${ref}.${String(p.getState_PinNumber())}`, [p.getState_X(), p.getState_Y()]);
		const spec = labParts.find(s => s.model === props['Prelude Device']);
		const model = spec?.model ?? String(props['Sim Model Title'] ?? props['Sim Model'] ?? '');
		versionParts.push({
			id,
			ref,
			x: item.getState_X?.() ?? 0,
			y: item.getState_Y?.() ?? 0,
			rotation: item.getState_Rotation?.() ?? 0,
			mirror: item.getState_Mirror?.() ?? false,
			value: String(props.Value ?? ''),
			model: JSON.stringify([model, item.getState_Component?.()?.uuid, item.getState_AddIntoBom?.(), item.getState_AddIntoPcb?.()]),
			pins: pads.map(pin => ({
				number: String(pin.getState_PinNumber()),
				name: pin.getState_PinName?.() ?? '',
				x: pin.getState_X(),
				y: pin.getState_Y(),
			})),
		});
	}
	const versionWires = [...wires.entries()].map(([id, w]) => ({
		id,
		net: w.getState_Net() ?? '',
		line: w.getState_Line(),
	}));
	const sheetVersion = computeSheetVersion(versionParts, versionWires, flags);
	if (!await sourceActive(context.page)) throw Error('读取原理图期间已切页');
	return { context, byRef, pinsByEndpoint, wires, flags, sheetVersion };
}

export async function previewSheetEdit(project: string, frame: string, ops: SheetOp[]) {
	const snapshot = await readSheetSnapshot();
	if (!project || !frame || snapshot.context.project !== project || snapshot.context.frame !== frame)
		throw new Error('当前工程或图页与请求不一致，请重新读取状态');
	const affectedRefs = new Set<string>();
	const endpoints: string[] = [];
	const expectedNetChanges: string[] = [];
	const issues: string[] = [];
	const plannedRefs = new Set(snapshot.byRef.keys());

	for (const [index, op] of ops.entries()) {
		if (!op || typeof op !== 'object') {
			issues.push(`第 ${index + 1} 项操作格式无效`);
			continue;
		}
		if (op.op === 'place') {
			if (!resolvePartSpec(op.model))
				issues.push(`不支持的器件模型 ${op.model}`);
			if (!op.ref || plannedRefs.has(op.ref))
				issues.push(`器件位号为空或已存在 ${op.ref}`);
			else
				plannedRefs.add(op.ref);
			affectedRefs.add(op.ref);
			expectedNetChanges.push(`+ ${op.ref} (${op.model})`);
		}
		else if (op.op === 'remove') {
			if (!plannedRefs.has(op.ref))
				issues.push(`未找到待移除器件 ${op.ref}`);
			else if (!snapshot.byRef.has(op.ref) || !restorable(snapshot.byRef.get(op.ref)!))
				issues.push(`${op.ref} 不是可完整恢复的独立实验器件，请在原理图中手动移除`);
			else
				plannedRefs.delete(op.ref);
			affectedRefs.add(op.ref);
			expectedNetChanges.push(`- ${op.ref}`);
		}
		else if (op.op === 'wire') {
			try {
				const from = parseEndpoint(op.from);
				const to = parseEndpoint(op.to);
				affectedRefs.add(from.ref);
				affectedRefs.add(to.ref);
				endpoints.push(op.from, op.to);
				if (!plannedRefs.has(from.ref))
					issues.push(`缺少起点器件 ${from.ref}`);
				if (!plannedRefs.has(to.ref))
					issues.push(`缺少终点器件 ${to.ref}`);
				if (snapshot.byRef.has(from.ref) && !snapshot.pinsByEndpoint.has(op.from))
					issues.push(`未找到起点引脚 ${op.from}`);
				if (snapshot.byRef.has(to.ref) && !snapshot.pinsByEndpoint.has(op.to))
					issues.push(`未找到终点引脚 ${op.to}`);
				expectedNetChanges.push(`+ wire ${op.from} <-> ${op.to}${op.net ? ` (${op.net})` : ''}`);
			}
			catch (error) {
				issues.push(error instanceof Error ? error.message : String(error));
			}
		}
		else if (op.op === 'unwire') {
			if (!op.wireId && !(op.from && op.to) && !op.net)
				issues.push(`第 ${index + 1} 项 unwire 缺少 wireId、from/to 或 net`);
			if (op.from) {
				endpoints.push(op.from);
				affectedRefs.add(op.from.split('.')[0]);
			}
			if (op.to) {
				endpoints.push(op.to);
				affectedRefs.add(op.to.split('.')[0]);
			}
			expectedNetChanges.push(`- wire ${op.wireId ?? (op.from && op.to ? `${op.from} <-> ${op.to}` : op.net)}`);
		}
		else if (op.op === 'set_value') {
			if (!plannedRefs.has(op.ref))
				issues.push(`未找到待改值器件 ${op.ref}`);
			affectedRefs.add(op.ref);
			expectedNetChanges.push(`~ ${op.ref}.Value = ${op.value}`);
		}
		else {
			issues.push(`未知操作类型 ${String((op as { op?: string }).op)}`);
		}
	}

	return {
		project,
		frame,
		sheetVersion: snapshot.sheetVersion,
		opsCount: ops.length,
		affectedRefs: [...affectedRefs].sort(),
		endpoints: [...new Set(endpoints)].sort(),
		expectedNetChanges,
		canApply: issues.length === 0,
		issues,
	};
}

type UndoEntry
	= | { kind: 'delete_wire'; id: string }
		| { kind: 'delete_component'; id: string }
		| { kind: 'restore_wire'; line: number[][] | number[]; net?: string }
		| { kind: 'restore_component'; spec: CatalogPart | 'R' | 'LED' | 'SW' | 'V' | 'G'; ref: string; x: number; y: number; rotation: number; mirror: boolean; otherProperty: Record<string, string | number | boolean> }
		| { kind: 'restore_value'; id: string; otherProperty: Record<string, string | number | boolean> };

export async function applySheetEdit(project: string, frame: string, expectedSheetVersion: string, ops: SheetOp[]) {
	const api = eda.sch_PrimitiveComponent;
	const wireApi = eda.sch_PrimitiveWire;
	const initial = await readSheetSnapshot();
	if (!project || !frame || initial.context.project !== project || initial.context.frame !== frame)
		throw new Error('当前工程或图页与请求不一致，请重新读取状态');
	if (!expectedSheetVersion || initial.sheetVersion !== expectedSheetVersion)
		throw new SheetVersionMismatch(expectedSheetVersion || '(missing)', initial.sheetVersion);

	const preview = await previewSheetEdit(project, frame, ops);
	if (preview.sheetVersion !== expectedSheetVersion)
		throw new SheetVersionMismatch(expectedSheetVersion, preview.sheetVersion);
	if (!preview.canApply)
		throw new Error(`图纸修改预检失败 · ${preview.issues.join('；')}`);

	const system = await eda.lib_LibrariesList.getSystemLibraryUuid();
	let library: string | undefined;
	const ensure = async () => {
		if (!await sourceActive(initial.context.page))
			throw new Error('写图期间已切页，已停止写入');
	};

	const fresh = await readSheetSnapshot();
	await ensure();
	if (fresh.sheetVersion !== expectedSheetVersion)
		throw new SheetVersionMismatch(expectedSheetVersion, fresh.sheetVersion);
	const undo: UndoEntry[] = [];
	const liveRef = new Map(initial.byRef);
	const livePins = new Map(initial.pinsByEndpoint);
	const liveWires = new Map(initial.wires);
	const createdRefs: string[] = [];
	const removedRefs: string[] = [];
	const createdWireIds: string[] = [];
	const removedWireIds: string[] = [];
	const valueChecks: { ref: string; value: string }[] = [];

	try {
		for (const op of ops) {
			await ensure();
			if (op.op === 'place') {
				const spec = resolvePartSpec(op.model)!;
				const local = typeof spec !== 'string';
				if (!system)
					throw new Error('系统器件库不可用');
				if (local) {
					library ??= await lab.install();
					if (!library)
						throw new Error('Prelude 器件库不可用');
				}
				await ensure();
				const placed = await api.create(
					typeof spec !== 'string' ? { libraryUuid: library!, uuid: spec.deviceId } : { libraryUuid: system, uuid: body(spec).uuid },
					op.x, op.y, undefined, op.rotation ?? 0, false, false, false,
				);
				if (!placed)
					throw new Error(`器件放置失败 ${op.ref}`);
				const id = placed.getState_PrimitiveId();
				undo.push({ kind: 'delete_component', id });
				const props = { ...placed.getState_OtherProperty(), ...(local ? spec.attributes(system) : {}) };
				if (op.value !== undefined) {
					props.Value = op.value;
					if (!local && body(spec).value) props[body(spec).value!] = op.value;
					valueChecks.push({ ref: op.ref, value: op.value });
				}
				const otherProperty = copyValue(props, undefined, op.value ?? String(props['Sim Model Title'] ?? ''));
				await ensure();
				if (!await api.modify(id, { designator: op.ref, otherProperty }))
					throw new Error(`无法设置器件 ${op.ref}`);
				const pads = await api.getAllPinsByPrimitiveId(id) ?? [];
				for (const p of pads)
					livePins.set(`${op.ref}.${String(p.getState_PinNumber())}`, [p.getState_X(), p.getState_Y()]);
				liveRef.set(op.ref, placed);
				createdRefs.push(op.ref);
			}
			else if (op.op === 'remove') {
				const target = liveRef.get(op.ref);
				if (!target)
					throw new Error(`未找到待移除器件 ${op.ref}`);
				const id = target.getState_PrimitiveId();
				const props = { ...(target.getState_OtherProperty() ?? {}) } as Record<string, string | number | boolean>;
				const spec = restorable(target);
				if (!spec) throw Error(`无法完整恢复 ${op.ref}，已取消移除`);
				const restore: UndoEntry = {
					kind: 'restore_component',
					spec,
					ref: op.ref,
					x: target.getState_X(),
					y: target.getState_Y(),
					rotation: target.getState_Rotation(),
					mirror: target.getState_Mirror(),
					otherProperty: props,
				};
				if (!await api.delete([id]))
					throw new Error(`移除器件失败 ${op.ref}`);
				undo.push(restore);
				liveRef.delete(op.ref);
				for (const key of [...livePins.keys()]) {
					if (key.startsWith(`${op.ref}.`))
						livePins.delete(key);
				}
				removedRefs.push(op.ref);
			}
			else if (op.op === 'wire') {
				const from = parseEndpoint(op.from);
				const to = parseEndpoint(op.to);
				// Always read fresh live pin coordinates from the editor right before routing.
				const fromItem = liveRef.get(from.ref);
				const toItem = liveRef.get(to.ref);
				if (!fromItem || !toItem)
					throw new Error(`接线目标器件不存在 ${op.from} / ${op.to}`);
				const [fromPads, toPads] = await Promise.all([
					api.getAllPinsByPrimitiveId(fromItem.getState_PrimitiveId()),
					api.getAllPinsByPrimitiveId(toItem.getState_PrimitiveId()),
				]);
				const startPad = fromPads?.find(p => String(p.getState_PinNumber()) === from.pin);
				const endPad = toPads?.find(p => String(p.getState_PinNumber()) === to.pin);
				if (!startPad || !endPad)
					throw new Error(`未读到最新引脚坐标 ${op.from} / ${op.to}`);
				const start: Location = [startPad.getState_X(), startPad.getState_Y()];
				const end: Location = [endPad.getState_X(), endPad.getState_Y()];
				const pathPoints: Location[] = [start, ...(op.waypoints ?? []), end];
				const segments = buildManhattan(pathPoints);
				const created = await wireApi.create(segments, op.net || undefined);
				if (!created)
					throw new Error(`接线失败 ${op.from} <-> ${op.to}`);
				const wireId = created.getState_PrimitiveId();
				undo.push({ kind: 'delete_wire', id: wireId });
				liveWires.set(wireId, created);
				createdWireIds.push(wireId);
			}
			else if (op.op === 'unwire') {
				const matches: ISCH_PrimitiveWire[] = [];
				if (op.wireId) {
					const found = liveWires.get(op.wireId);
					if (found)
						matches.push(found);
				}
				else if (op.from && op.to) {
					const p1 = livePins.get(op.from);
					const p2 = livePins.get(op.to);
					if (p1 && p2) {
						for (const w of liveWires.values()) {
							const line = w.getState_Line();
							if (wireTouches(line, p1) && wireTouches(line, p2) && (!op.net || w.getState_Net() === op.net))
								matches.push(w);
						}
					}
				}
				else if (op.net) {
					for (const w of liveWires.values()) {
						if (w.getState_Net() === op.net)
							matches.push(w);
					}
				}
				if (!matches.length)
					throw new Error('未找到匹配的待删导线');
				const ids = matches.map(w => w.getState_PrimitiveId());
				if (!await wireApi.delete(ids))
					throw new Error('删除导线失败');
				for (const w of matches)
					undo.push({ kind: 'restore_wire', line: w.getState_Line(), net: w.getState_Net() || undefined });
				for (const id of ids) {
					liveWires.delete(id);
					removedWireIds.push(id);
				}
			}
			else if (op.op === 'set_value') {
				const target = liveRef.get(op.ref);
				if (!target)
					throw new Error(`未找到待改值器件 ${op.ref}`);
				const id = target.getState_PrimitiveId();
				const prevProps = { ...(target.getState_OtherProperty() ?? {}) } as Record<string, string | number | boolean>;
				undo.push({ kind: 'restore_value', id, otherProperty: prevProps });
				const nextProps = { ...prevProps, Value: op.value };
				if (!await api.modify(id, { otherProperty: nextProps }))
					throw new Error(`修改数值失败 ${op.ref}`);
				valueChecks.push({ ref: op.ref, value: op.value });
			}
		}

		// Read back directly from EDA after applying all ops.
		await ensure();
		const drawn = await readLabWires();
		for (const id of createdWireIds) {
			if (!drawn.has(id))
				throw new Error(`新增导线未能从 EDA 回读 ${id}`);
		}
		for (const id of removedWireIds) {
			if (drawn.has(id))
				throw new Error(`已删导线仍在 EDA 中 ${id}`);
		}
		const after = await readSheetSnapshot();
		for (const ref of createdRefs) {
			if (!after.byRef.has(ref))
				throw new Error(`新增器件未能从 EDA 回读 ${ref}`);
		}
		for (const ref of removedRefs) {
			if (after.byRef.has(ref))
				throw new Error(`已删器件仍在 EDA 中 ${ref}`);
		}
		for (const [ref, value] of new Map(valueChecks.map(v => [v.ref, v.value]))) {
			const actual = String(after.byRef.get(ref)?.getState_OtherProperty()?.Value ?? '');
			if (actual !== value)
				throw new Error(`${ref} 数值回读不一致（期望 ${value}，实际 ${actual}）`);
		}
		let connections;
		try {
			const view = await openSourceSimulation(initial.context.page);
			connections = summarizeConnections(view.board);
		}
		catch {
			connections = undefined;
		}
		return {
			project,
			frame,
			previousSheetVersion: initial.sheetVersion,
			sheetVersion: after.sheetVersion,
			applied: ops.length,
			affectedRefs: preview.affectedRefs,
			createdWireIds,
			removedWireIds,
			...(connections ? { connections } : {}),
		};
	}
	catch (error) {
		let rollbackIncomplete = false;
		try {
			await ensure();
			for (const entry of undo.reverse()) {
				await ensure();
				try {
					if (entry.kind === 'delete_wire')
						rollbackIncomplete = !await wireApi.delete([entry.id]) || rollbackIncomplete;
					else if (entry.kind === 'delete_component')
						rollbackIncomplete = !await api.delete([entry.id]) || rollbackIncomplete;
					else if (entry.kind === 'restore_wire')
						rollbackIncomplete = !await wireApi.create(entry.line, entry.net) || rollbackIncomplete;
					else if (entry.kind === 'restore_value')
						rollbackIncomplete = !await api.modify(entry.id, { otherProperty: entry.otherProperty }) || rollbackIncomplete;
					else if (entry.kind === 'restore_component') {
						const lib = typeof entry.spec !== 'string' ? (library ??= await lab.install()) : system;
						if (!lib)
							rollbackIncomplete = true;
						else {
							await ensure();
							const restored = await api.create(
								typeof entry.spec !== 'string' ? { libraryUuid: lib, uuid: entry.spec.deviceId } : { libraryUuid: lib, uuid: body(entry.spec).uuid },
								entry.x, entry.y, undefined, entry.rotation, entry.mirror, false, false,
							);
							await ensure();
							if (!restored || !await api.modify(restored.getState_PrimitiveId(), { designator: entry.ref, otherProperty: entry.otherProperty }))
								rollbackIncomplete = true;
						}
					}
				}
				catch {
					rollbackIncomplete = true;
				}
			}
		}
		catch {
			rollbackIncomplete = true;
		}
		const base = error instanceof Error ? error.message : String(error);
		const wrapped = Object.assign(new Error(rollbackIncomplete ? `${base}（撤销未完全成功，请核对当前图页差异）` : base), {
			rollbackIncomplete,
		});
		throw wrapped;
	}
}
