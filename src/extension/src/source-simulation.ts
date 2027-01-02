import { flagAnchors } from './power-flags.ts';
import { ownedRails } from '../../core/devices/power.ts';
import { isAnalog } from '../../core/devices/analog-models.ts';
import { isAnalyzer, bindInstruments, readAnalyzer } from './analyzer-device.ts';
import { loadBindings } from './binding-panel.ts';
import { isSchematic } from './automation.ts';
import { bindingState, compileBindings, type Choices } from './bindings.ts';
import { defaults, solve } from './circuit.ts';
import { computeSheetVersion, labNetwork } from './lab-network.ts';
import { labKey, labParts, labVersion } from './lab-parts.ts';
import { terminals } from './probes.ts';
import { solvers } from './signals/solver.ts';
import { canonicalNet } from '../../core/circuit/topology.ts';
import { body, definition } from './registry.ts';
import { isScope, readScope } from './scope-device.ts';
import { readPage, readRawPage } from './sheet.ts';

// Model ids in a saved page differ from catalogue device ids. Pin 1 of
// the native LED is A, whereas the existing package model numbers K first.
// A two-terminal SPST has one physical pad per equipotential pair of
// the four-terminal switch model. Neither side is shorted to the other.
const systemParts = new Map([
	['297204aca42f4c8b975c2bc006e9ca18', { title: 'SPST', model: 'bzcn.tsa016', pins: [1, 1, 2, 2] }],
	['44bd69847a634b36a1289e6297577e87', { title: 'LED', model: 'xinglight.green', pins: [2, 1] }],
	['8be60972bfca48309599b114ee1ccaf4', { title: 'Resistor', model: 'generic.resistor', pins: [1, 2] }],
	['e361280e076044b7ac25ead4da468c6c', { title: 'Rail', model: '3V3', pins: [1] }],
	[body('meterGround').uuid, { title: 'Ground', model: 'GND', pins: [1] }],
]);

export type SourcePage = Awaited<ReturnType<typeof readPage>>;

export async function sourceActive(page: SourcePage) {
	if (!isSchematic(page)) return false;
	const { tabId, uuid, parentProjectUuid } = page;
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	return isSchematic(doc) && doc.tabId === tabId && doc.uuid === uuid && doc.parentProjectUuid === parentProjectUuid;
}

// A non-PCB part may be absent from the manufacturing netlist. Join only
// verified virtual symbols to the actual wires. A known pin on a wire anchors
// it to the exported net. Never invent a replacement for an unknown part.
async function includeVirtualParts(raw: Awaited<ReturnType<typeof readRawPage>>,
	items: Map<string, ISCH_PrimitiveComponent>, flags: { x: number; y: number; name: string }[]) {
	const { symbols, components, wires } = raw;
	const missing = symbols.filter(symbol => {
		const item = items.get(symbol.id);
		return item && !components[symbol.uid] && !isAnalyzer(item) && !isScope(item);
	});
	if (!missing.length) return;
	const graph = labNetwork(wires.map(w => ({ line: w.line, label: canonicalNet(w.net) })), flags, true);
	const names = new Map<string, string>();
	const occupied = new Set(graph.labeled);
	for (const symbol of symbols) {
		const part = components[symbol.uid];
		if (!part) continue;
		for (const info of Object.values(part.pinInfoMap)) {
			if (!info.net) continue;
			const net = canonicalNet(info.net);
			occupied.add(net);
			const pin = symbol.pins.find(p => p.number === String(info.number));
			if (!pin) continue;
			const path = graph.net(pin.x, pin.y);
			if (!path) continue;
			const prior = names.get(path) ?? (graph.labeled.has(path) ? path : undefined);
			if (prior && prior !== net)
				throw Error(`${symbol.ref}.${info.number} 的导线 ${prior} 与网表 ${net} 冲突，请核对接点`);
			names.set(path, net);
		}
	}
	for (const symbol of missing) {
		const item = items.get(symbol.id)!;
		const props = item.getState_OtherProperty() ?? {};
		const uuid = item.getState_Component?.()?.uuid;
		const spec = labParts.find(p => p.model === props[labKey] && String(props[labVersion]) === String(definition(p.model).version)
			&& (p.deviceId === uuid || props['Prelude Library'] === '扩展库'));
		const kind = systemParts.get(String(props['Sim Model']))?.title;
		const systemId = { Resistor: 'R', LED: 'LED', SPST: 'SW', Rail: 'V', Ground: 'G' } as const;
		const system = !!kind && kind === props['Sim Model Title'] && Object.hasOwn(systemId, kind)
			&& uuid === body(systemId[kind as keyof typeof systemId]).uuid;
		if ((!spec && !system) || item.getState_AddIntoPcb?.() === true)
			throw Error(`${symbol.ref} 不在原理图网表，无法确认器件与接线`);
		const pads = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(symbol.id) ?? [];
		const pinInfoMap = Object.create(null);
		if (!pads.length || pads.length !== symbol.pins.length || (spec && spec.pins.length !== pads.length))
			throw Error(symbol.ref + ' 的端子数不符');
		for (const pad of pads) {
			const number = String(pad.getState_PinNumber());
			const name = pad.getState_PinName() ?? '';
			const x = pad.getState_X(), y = pad.getState_Y();
			if (pinInfoMap[number] || !symbol.pins.some(p => p.number === number && p.x === x && p.y === y)
				|| (spec && !spec.pins.some(p => p.number === number && p.name === name)))
				throw Error(`${symbol.ref}.${number} 的端子与器件登记不符`);
			const path = graph.net(x, y);
			if (path && !names.has(path) && !graph.labeled.has(path)) {
				let net = 'prelude-' + path;
				while (occupied.has(net)) net += '_';
				names.set(path, net);
				occupied.add(net);
			}
			pinInfoMap[number] = { number, name, net: names.get(path) ?? path };
		}
		components[symbol.uid] = { props: { ...Object.fromEntries(Object.entries(props).map(([k, v]) => [k, String(v)])),
			Designator: symbol.ref, Device: uuid ?? '' }, pinInfoMap };
	}
}

// The exported netlist owns production pins. Geometry supplies virtual
// terminals, instrument leads and the temporary display layer.
export async function readSourceSimulation(page: SourcePage) {
	if (!await sourceActive(page))
		throw new Error('普通原理图已切换');
	const drawing = await readRawPage(page.uuid, true);
	const { symbols, components, wires, devices: library } = drawing;
	const items = await eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType, false);
	const byId = new Map(items.map(item => [item.getState_PrimitiveId(), item]));
	const primitives = await eda.sch_PrimitiveComponent.getAll();
	const netFlags = primitives.filter(p => p.getState_ComponentType() === 'netflag');
	const frame = primitives.find(p => p.getState_ComponentType() === 'sheet');
	const frameProps = frame?.getState_OtherProperty?.();
	const titleBlock = frame && frameProps && String(frameProps['Title Block']) === '1'
		? { x: frame.getState_X(), y: frame.getState_Y(), width: Number(frameProps.Width), height: Number(frameProps.Height),
			position: Number(frameProps['Title Block Position']) } : undefined;
	const anchor = flagAnchors(wires);
	const labels = netFlags.map(p => anchor(p.getState_X(), p.getState_Y(), p.getState_Net() ?? ''));
	await includeVirtualParts(drawing, byId, labels.filter(p => p.attached && p.name));
	const devices = [];
	const instrumentOrigins: Array<{ x: number; y: number }> = [];
	const defaults: Choices = Object.create(null);
	const modelSymbols = [];
	const physicalSwitches = new Set<string>();
	const modelComponents = Object.fromEntries(Object.entries(components).map(([uid, component]) =>
		[uid, { props: { ...component.props }, pinInfoMap: Object.fromEntries(Object.entries(component.pinInfoMap)
			.map(([key, pin]) => [key, { ...pin }])) }]));
	const supplies = new Map<string, string>();
	const sources: Array<{ x: number; y: number; name: string }> = [];
	const identity = new Map<string, unknown>();
	for (const symbol of symbols) {
		const item = byId.get(symbol.id);
		if (!item)
			throw new Error('读取期间器件已变化，请重新开始');
		if (isAnalyzer(item) || isScope(item)) {
			instrumentOrigins.push({ x: symbol.x, y: symbol.y });
			const scope = isScope(item);
			devices.push({ kind: scope ? 'scope' as const : 'analyzer' as const,
				body: scope ? await readScope(item) : await readAnalyzer(item) });
			delete modelComponents[symbol.uid];
			continue;
		}
		const component = modelComponents[symbol.uid];
		const props = item.getState_OtherProperty() ?? {};
		identity.set(symbol.uid, [item.getState_Component()?.uuid, props[labKey], props[labVersion], props['Sim Model'],
			props['Sim Model Title'], props['Voltage[V]'], props.Value]);
		const factory = systemParts.get(String(props['Sim Model']));
		const builtin = factory?.title === props['Sim Model Title'] ? factory : undefined;
		if (component && (builtin?.title === 'Rail' || builtin?.title === 'Ground')) {
			const rail = builtin.title === 'Rail';
			const voltage = String(props['Voltage[V]']).trim();
			if (rail && !/^(?:3\.30*|5(?:\.0+)?)\s*V?$/i.test(voltage))
				throw Error(`${symbol.ref} 的供电需设为 3.3 V 或 5 V`);
			const pins = Object.values(component.pinInfoMap);
			if (pins.length !== 1)
				throw Error(`${symbol.ref} 的电源端子不明确`);
			const net = pins[0].net;
			const name = rail ? voltage.startsWith('5') ? '5V' : '3V3' : 'GND';
			if (symbol.pins.length === 1) sources.push({ ...symbol.pins[0], name });
			if (net) {
				const previous = supplies.get(net) ?? canonicalNet(net);
				if (['3V3', 'GND', '5V'].includes(previous) && previous !== name)
					throw Error(symbol.ref + ' · ' + name + ' 与 ' + previous + ' 在原理图上短路');
				supplies.set(net, name);
			}
			delete modelComponents[symbol.uid];
			continue;
		}
		if (component && builtin?.title === 'SPST') {
			const [left, right] = [1, 2].map(n => Object.values(component.pinInfoMap).find(pin => String(pin.number) === String(n)));
			const [a, b] = [1, 2].map(n => symbol.pins.find(pin => pin.number === String(n)));
			if (!left || !right || !a || !b || symbol.pins.length !== 2 || Object.values(component.pinInfoMap).length !== 2)
				throw Error(`${symbol.ref} 的 SPST 引脚与模型不符`);
			component.pinInfoMap = Object.fromEntries([left, left, right, right].map((pin, i) =>
				[String(i + 1), { ...pin, number: String(i + 1) }]));
			modelSymbols.push({ ...symbol, pins: [a, a, b, b].map((pin, i) => ({ ...pin, number: String(i + 1) })) });
			defaults[symbol.uid] = { profile: builtin.model, pins: { '1': '1', '2': '2', '3': '3', '4': '4' } };
			physicalSwitches.add(symbol.uid);
			continue;
		}
		modelSymbols.push(symbol);
		if (!component)
			continue;
		if (builtin?.title === 'LED' || builtin?.title === 'Resistor') {
			defaults[symbol.uid] = { profile: builtin.model,
				pins: Object.fromEntries(builtin.pins.map((physical, n) => [String(n + 1), String(physical)])) };
		}
		const spec = labParts.find(candidate => candidate.model === props[labKey]
			&& (candidate.deviceId === item.getState_Component()?.uuid
				|| (props['Prelude Library'] === '扩展库'
					&& candidate.pins.length === symbol.pins.length && candidate.pins.every(p => symbol.pins.some(s => s.number === p.number)
						&& Object.values(component.pinInfoMap).some(pin => String(pin.number) === p.number && pin.name === p.name)))));
		if (spec && String(props[labVersion]) === String(definition(spec.model).version)) {
			defaults[symbol.uid] = { profile: spec.model, pins: Object.fromEntries(symbol.pins.map(pin => [pin.number, pin.number])) };
		}
	}
	for (const component of Object.values(modelComponents)) {
		for (const pin of Object.values(component.pinInfoMap))
			pin.net = supplies.get(pin.net) ?? canonicalNet(pin.net);
	}
	// Share a single configuration across all symbols of a network. Binding does not edit the drawing.
	// The first flag anchors the source and the return goes to the reference.
	const seenFlags = new Map<string, string>();
	const flagIds = new Map<string, string>();
	for (const [index, flag] of [...labels.entries()].sort(([a], [b]) =>
		String(netFlags[a].getState_PrimitiveId?.()).localeCompare(String(netFlags[b].getState_PrimitiveId?.())))) {
		const net = supplies.get(flag.name) ?? flag.name;
		const id = netFlags[index].getState_PrimitiveId?.();
		if (net === 'GND' || !id) continue;
		const prior = net && seenFlags.get(net);
		const uid = prior || '@rail-' + id;
		flagIds.set(id, uid);
		if (prior) continue;
		if (net) seenFlags.set(net, uid);
		const ref: string = '@' + (net || '未命名' + (modelSymbols.length + 1));
		if (Object.hasOwn(modelComponents, uid)) throw Error('电源符号实例冲突 ' + ref);
		modelSymbols.push({ id, uid, ref, x: flag.x, y: flag.y, rotation: 0, mirror: false,
			pins: [{ number: '1', x: flag.x, y: flag.y }] });
		modelComponents[uid] = { props: { Designator: ref, PreludeNetFlag: '1', 'Manufacturer Part': net ? '网络 ' + net : '未命名电源符号',
			PreludeFixed: sources.some(p => p.name === net) ? '1' : '' },
			pinInfoMap: { '1': { number: '1', name: 'NET', net } } };
	}
	const raw = { partial: true, symbols: modelSymbols, components: modelComponents,
		wires: wires.map(wire => ({ ...wire, net: supplies.get(wire.net) ?? canonicalNet(wire.net) })), devices: library };
	const scope = JSON.stringify([page.parentProjectUuid, page.uuid]);
	const saved = loadBindings(raw, scope);
	const confirmed = { ...defaults, ...saved.manual };
	const state = bindingState(raw, confirmed, saved.templates);
	const choices = Object.fromEntries(state.rows.flatMap(row => row.choice && row.origin !== 'unbound' ? [[row.uid, row.choice]] : []));
	const flags = [...labels.map(p => ({ x: p.x, y: p.y, name: supplies.get(p.name) ?? p.name })), ...sources];
	const sheetVersion = computeSheetVersion(symbols.map(s => ({
		...s,
		value: components[s.uid]?.props.Value ?? '',
		model: JSON.stringify([s.uid, identity.get(s.uid), components[s.uid]?.props.Device, components[s.uid]?.props.Symbol]),
		pins: s.pins.map(pin => ({ ...pin, name: Object.values(components[s.uid]?.pinInfoMap ?? {})
			.find(p => String(p.number) === pin.number)?.net ?? '' })),
	})), wires.map(w => ({ id: '', net: w.net, line: w.line })), flags);
	if (!await sourceActive(page))
		throw new Error('读取期间已切换原理图');
	return { raw, flagIds, scope, confirmed, state, choices, sheetVersion, devices, instrumentOrigins, flags, physicalSwitches, sources, titleBlock };
}

export async function buildSourceSimulation(page: SourcePage) {
	const data = await readSourceSimulation(page);
	const missing = data.state.rows.filter(row => row.origin === 'unbound');
	if (missing.length)
		throw new Error('请先在「Prelude → 原理图 → 器件与引脚映射」核对 ' + missing.map(row => `${row.ref} · ${row.reason}`).join('、'));
	const board = compileBindings(data.raw, data.choices, true);
	board.instrumentOrigins = data.instrumentOrigins;
	board.titleBlock = data.titleBlock;
	const owned = ownedRails(board.parts);
	for (const source of data.sources) if (owned.has(source.name))
		throw Error(source.name + ' 已接固定电源，不能再绑定供电入口、稳压输出或仅网络标记');
	for (const sw of board.switches) {
		if (data.physicalSwitches.has(sw.uid))
			sw.physical = { '1': '1', '2': '1', '3': '2', '4': '2' };
	}
	board.pinSimulation = true;
	solve(board, new Set(), 0, 0);
	// Validate pad-independent wiring at rest. A live timer may be driven by
	// firmware, so only enforce static constraints on mixed circuits here.
	if (board.analog && board.parts.some(p => isAnalog(p.model)) && !board.parts.some(p => p.model === 'source')) {
		const preflight = solvers.get()(board, defaults(), 160);
		try {
			preflight.drive([], new Set(board.parts.filter(p => p.power?.enabled).map(p => p.uid)), 0);
		}
		finally {
			preflight.dispose?.();
		}
	}
	const pads = terminals(board, board);
	const ground = (name: string) => name === 'GND';
	const powerPads = data.flags.filter(flag => flag.name).map(flag => ({
		x: flag.x, y: flag.y, net: flag.name, id: flag.name, label: flag.name,
	}));
	board.powerPads = powerPads;
	const grounds = new Set(powerPads.filter(pin => ground(pin.net)).map(pin => `${pin.x},${pin.y}`));
	return {
		raw: data.raw, flagIds: data.flagIds,
		board,
		terminals: pads,
		instruments: bindInstruments(data.devices, board, [...pads, ...powerPads], grounds),
		measured: [],
		measuredNets: new Set<string>(),
		resistorOrder: board.resistors.map(p => p.uid),
		sheetVersion: data.sheetVersion,
		wireIds: [],
	};
}
