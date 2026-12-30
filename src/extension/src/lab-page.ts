import type { Board, Component, SymbolInstance } from './board.ts';
import type { Terminal } from './probes.ts';
import { bindInstruments, isAnalyzer } from './analyzer-device.ts';
import { bindingModels } from './bindings.ts';
import { convert, optionalModelPin } from './board.ts';
import { solve } from './circuit.ts';
import { computeSheetVersion, labNetwork, readLabWires, summarizeConnections } from './lab-network.ts';
import { hasLabController, labKey, labParts, labVersion } from './lab-parts.ts';
import { instruments, measuredNetworks, measuredPins } from './meters.ts';
import { terminals } from './probes.ts';
import { body, definition } from './registry.ts';
import { isScope } from './scope-device.ts';
import { checkValues } from './simulation-values.ts';

// Model ids in a saved page differ from catalogue device ids. Pin 1 of
// the native LED is A, whereas the existing package model numbers K first.
// A two-terminal SPST has one physical pad per equipotential pair of
// the four-terminal switch model. Neither side is shorted to the other.
const standard = new Map([
	['297204aca42f4c8b975c2bc006e9ca18', { title: 'SPST', model: 'bzcn.tsa016', pins: [1, 1, 2, 2] }],
	['44bd69847a634b36a1289e6297577e87', { title: 'LED', model: 'xinglight.green', pins: [2, 1] }],
	['8be60972bfca48309599b114ee1ccaf4', { title: 'Resistor', model: 'generic.resistor', pins: [1, 2] }],
	['e361280e076044b7ac25ead4da468c6c', { title: 'Rail', model: '3V3', pins: [1] }],
	[body('meterGround').uuid, { title: 'Ground', model: 'GND', pins: [1] }],
]);

export function assertLabItems(items: ISCH_PrimitiveComponent[]) {
	if (items.some((p) => {
		const props = p.getState_OtherProperty();
		return props?.CosimDraft || props?.CosimPageV2 || props?.CosimUID;
	})) {
		throw new Error('工程副本或草稿不能作为独立示例图启动，请从原图核对绑定');
	}
	if (!hasLabController(items))
		throw new Error('请从 Prelude 器件库放置主控');
}

export function labBindings(board: Board, sheetVersion?: string) {
	const rows = board.parts.map((part) => {
		const model = [...standard.values()].find(s => s.model === part.profile);
		const pads: Record<string, string> = {};
		const pins = definition(part.profile).pins.filter(pad => !part.physical || part.physical[pad.number]).map(({ number, label }) => {
			const actual = String(model?.pins[Number(number) - 1] ?? number);
			pads[number] = actual;
			const net = part.nets[Number(number)];
			return { number: actual, name: label, net: net.startsWith('\0') ? '' : net };
		});
		return { uid: part.uid, ref: part.ref, pins, origin: 'lab', value: part.props.Value, choice: { profile: part.profile, pins: pads } };
	});
	return {
		readOnly: true,
		rows,
		models: bindingModels().filter(s => rows.some(row => row.choice.profile === s.id)),
		...(sheetVersion ? { sheetVersion } : {}),
		connections: summarizeConnections(board),
	};
}

export async function readLabPage(items: ISCH_PrimitiveComponent[]) {
	assertLabItems(items);
	checkValues(items);
	const all = await eda.sch_PrimitiveComponent.getAll();
	const lines = await readLabWires(new Set(all.map(p => p.getState_PrimitiveId())));
	const flags = all.filter(p => p.getState_ComponentType() === 'netflag')
		.map(p => ({ x: p.getState_X(), y: p.getState_Y(), name: p.getState_Net() ?? '' }));
	const graph = labNetwork([...lines.values()].map(w => ({
		line: w.getState_Line(),
		label: w.getState_Net(),
	})), flags);
	const ids = new Set<string>();
	const symbols: SymbolInstance[] = [];
	const components: Record<string, Component> = {};
	const profiles: Record<string, string> = {};
	const refs = new Set<string>();
	const groundPads: Terminal[] = [];
	const versionParts: Parameters<typeof computeSheetVersion>[0] = [];
	for (const item of items) {
		const id = item.getState_PrimitiveId();
		const ref = item.getState_Designator() || '';
		const props = item.getState_OtherProperty() ?? {};
		const type = String(props['Sim Model Title']);
		const model = String(props['Sim Model']);
		if (!ref || !id || refs.has(ref))
			throw new Error(`器件位号为空或重复，请重新分配 ${ref}`);
		refs.add(ref);
		const spec = labParts.find(s => s.model === props[labKey]);
		const native = standard.get(model);
		if (!spec && !native) {
			if (isAnalyzer(item) || isScope(item) || (!props[labKey] && ['PRV', 'PRX', 'Scope'].includes(type)))
				continue; // validated separately by instruments()
			throw new Error(`${ref} 缺少可用的仿真模型`);
		}
		if (spec
			? model !== body('probe').uuid || type !== 'PRV' || String(props[labVersion]) !== String(definition(spec.model).version)
			: props[labKey] || native!.title !== type) {
			throw new Error(`${ref} 器件版本或仿真属性不匹配`);
		}
		const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
		if (!pins?.length || pins.length !== (spec?.pins.length ?? new Set(native!.pins).size))
			throw new Error(`${ref} 引脚数量与器件不匹配`);
		versionParts.push({
			id,
			ref,
			x: item.getState_X?.() ?? 0,
			y: item.getState_Y?.() ?? 0,
			rotation: item.getState_Rotation?.() ?? 0,
			mirror: item.getState_Mirror?.() ?? false,
			value: String(props.Value ?? ''),
			model: spec?.model ?? native!.model,
			pins: pins.map(pin => ({
				number: String(pin.getState_PinNumber()),
				name: pin.getState_PinName?.() ?? '',
				x: pin.getState_X(),
				y: pin.getState_Y(),
			})),
		});
		ids.add(id);
		if (native?.title === 'Rail' || native?.title === 'Ground') {
			const rail = native.title === 'Rail';
			if (rail && !/^3\.30*\s*V?$/i.test(String(props['Voltage[V]']).trim()))
				throw new Error(`${ref} 请将电源设置为 3.3 V`);
			const x = pins[0].getState_X();
			const y = pins[0].getState_Y();
			if (!rail && !graph.net(x, y)) {
				// A directly mated GND symbol has no wire. instruments()
				// must verify the matching reference pin at this exact point.
				ids.delete(id);
				continue;
			}
			graph.power(x, y, rail ? '3V3' : 'GND', ref);
			if (!rail)
				groundPads.push({ x, y, id, label: ref, net: 'GND' });
			continue;
		}
		const profile = definition(spec?.model ?? native!.model);
		const uid = `lab-${id}`;
		const component: Component = {
			props: {
				'Designator': ref,
				'Device': item.getState_Component()?.uuid ?? '',
				'Symbol': item.getState_Symbol()?.uuid ?? '',
				'Manufacturer Part': spec?.name ?? type,
				'Value': String(props.Value ?? ''),
			},
			pinInfoMap: {},
		};
		const physical = profile.pins.flatMap(({ number, label, role }) => {
			const actual = spec ? number : String(native!.pins[Number(number) - 1]);
			const p = pins.find(pin => String(pin.getState_PinNumber()) === actual);
			if (!p && spec && !spec.pins.some(pin => pin.number === number) && optionalModelPin(profile, role))
				return [];
			if (!p || (spec && p.getState_PinName() !== label))
				throw new Error(`${ref} 缺少实际引脚 ${actual} ${label}`);
			component.pinInfoMap[number] = { number, name: label, net: '' };
			return [{ number, x: p.getState_X(), y: p.getState_Y() }];
		});
		components[uid] = component;
		profiles[uid] = profile.id;
		symbols.push({ id, uid, ref, pins: physical, rotation: item.getState_Rotation(), mirror: item.getState_Mirror(), x: item.getState_X(), y: item.getState_Y() });
	}
	for (const part of symbols) {
		for (const pin of part.pins)
			components[part.uid].pinInfoMap[pin.number].net = graph.net(pin.x, pin.y);
	}
	const board = convert(symbols, components, graph.wires, profiles);
	for (const part of board.controllers.map(c => c.part)) {
		if (part.pins.length < definition(part.profile).pins.length)
			part.physical = Object.fromEntries(part.pins.map(pin => [pin.number, pin.number]));
	}
	for (const sw of board.switches)
		sw.physical = { 1: '1', 2: '1', 3: '2', 4: '2' };
	board.pinSimulation = true;
	solve(board, new Set(), 0, 0);
	const { devices, tips, grounds } = await instruments(items, ids);
	const pads = terminals(board, board);
	// A short reference wire can terminate only on the instrument and
	// a Ground. Keep these returns out of the assignable signal list.
	const instrumentPads = [...pads, ...groundPads];
	const versionWires = [...lines.entries()].map(([id, w]) => ({
		id,
		net: w.getState_Net() ?? '',
		line: w.getState_Line(),
	}));
	const sheetVersion = computeSheetVersion(versionParts, versionWires, flags);
	return {
		board,
		terminals: pads,
		instruments: bindInstruments(devices, board, instrumentPads, grounds),
		measured: measuredPins(board, tips, grounds),
		measuredNets: measuredNetworks(board, tips, grounds),
		resistorOrder: board.resistors.map(p => p.uid),
		sheetVersion,
		wireIds: [...lines.keys()],
	};
}
