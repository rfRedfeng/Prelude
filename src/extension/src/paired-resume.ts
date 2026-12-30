import type { RawPage } from './bindings.ts';
import type { Source } from './draft.ts';
import type { FlashStore } from './flash-store.ts';
import { compileBindings } from './bindings.ts';
import { convert } from './board.ts';
import { FlashUnavailable } from './flash-store.ts';
import { canonicalWire, captureOpenSource, directContext, layout, NativePage, unpack, verifyPairAnchors } from './native.ts';

type Mapping = NativePage['map'];
const format = 'paired-page-v1';
const fields = ['Device', 'Symbol', 'Designator', 'Value', 'Supplier Part', 'Manufacturer Part', 'Manufacturer', 'FootprintName'];

// Store only inputs used by conversion. In particular do not copy the raw
// netlist, library records, user attributes, connector credentials or firmware.
function compact(raw: RawPage, valueParts?: Set<string>): RawPage {
	const symbols = raw.symbols.map(({ id, uid, ref, x, y, rotation, mirror, pins }) => ({
		id,
		uid,
		ref,
		x,
		y,
		rotation,
		mirror,
		pins: pins.map(({ number, x, y }) => ({ number, x, y })),
	}));
	const components = Object.fromEntries(symbols.map(({ uid }) => {
		const { props, pinInfoMap } = raw.components[uid];
		const allowed = fields.filter(k => typeof props[k] === 'string' && (k !== 'Value' || !valueParts || valueParts.has(uid)));
		return [uid, {
			props: Object.fromEntries(allowed.map(k => [k, props[k]])),
			pinInfoMap: Object.fromEntries(Object.entries(pinInfoMap).map(([id, { number, name, net }]) => [id, { number, name, net }])),
		}];
	}));
	const wires = raw.wires.map(({ net, line, supply }) => ({
		net,
		line,
		supply: supply && { x: supply.x, y: supply.y, rotation: supply.rotation },
	}));
	return { symbols, components, wires };
}

function cacheKey(map: Mapping) {
	return JSON.stringify([format, map.project, map.frame, map.source, map.target]);
}

function identity(map: Mapping) {
	return JSON.stringify([cacheKey(map), map.mcu, map.bodies, map.layout, map.bindings, map.wires, map.wireState]);
}

function sourceWireState(view: NativePage) {
	return JSON.stringify(view.design.wires.map((w, i) => [view.map.wires[i], canonicalWire(w)]).sort());
}

export async function rememberPair(view: NativePage, store: FlashStore) {
	if (view.map.direct || !view.raw)
		return;
	// The live view may include temporary meter leads, while the on-sheet
	// index retains the wires at conversion. Cache only that baseline.
	const wireState = sourceWireState(view);
	const valueParts = new Set(view.source.parts.filter(p => p.model === 'R' || p.model === 'C').map(p => p.uid));
	const data = { identity: identity({ ...view.map, wireState }), raw: compact(view.raw, valueParts) };
	const bytes = new Uint8Array(await new Blob([JSON.stringify(data)]).arrayBuffer());
	await store.write(cacheKey(view.map), { name: format, bytes });
}

function mapping(context: Awaited<ReturnType<typeof directContext>>) {
	const { project, frame, target, items } = context;
	const marked = items.filter(item => item.getState_OtherProperty()?.CosimPageV2);
	if (marked.length !== 1)
		throw new Error('仿真页缺少唯一的配对标记');
	const marker = marked[0];
	const map = unpack(marker.getState_OtherProperty()!);
	if (map.project === '@portable' && map.target && !map.target.includes('@')) {
		map.project = project;
		map.target = `${map.target}@${project}`;
	}
	if (map.direct || !map.source || map.project !== project || map.frame !== frame
		|| !map.target.endsWith(`@${project}`) || (target && map.target !== target)
		|| marker.getState_PrimitiveId() !== map.mcu) {
		throw new Error('当前图页与配对标记不符');
	}
	return map;
}

class MissingSource extends Error {}

export async function reopenPair(store: FlashStore, fromOpenSource = false): Promise<NativePage> {
	try {
		let context = await directContext();
		const map = mapping(context);
		const expected = identity(map);
		const recheck = async () => {
			const current = await directContext();
			if (identity(mapping(current)) !== expected)
				throw new Error('恢复期间已切页或更换绑定');
			return current;
		};
		// Only an unavailable store or an absent key permits the explicit
		// read-only fallback. A present record must pass every cache check.
		let saved;
		try {
			saved = await store.read(cacheKey(map));
		}
		catch (error) {
			if (!fromOpenSource || !(error instanceof FlashUnavailable))
				throw error;
		}
		let input: RawPage;
		if (saved === undefined && fromOpenSource) {
			await recheck();
			const source = await captureOpenSource(map);
			if (!source)
				throw new MissingSource('请先打开同工程中配对的原理图页，保持打开，再回到仿真页双击主控');
			context = await recheck();
			input = source;
		}
		else {
			if (!saved || saved.name !== format)
				throw new Error('本机没有此页的配对记录');
			const data = JSON.parse(await new Blob([saved.bytes.slice()]).text());
			if (data.identity !== expected)
				throw new Error('配对标记或器件绑定已变');
			input = data.raw;
		}
		const raw: Source = { ...compact(input), devices: new Map() };
		const board = map.bindings ? compileBindings(raw, map.bindings) : convert(raw.symbols, raw.components, raw.wires);
		board.pinSimulation = true;
		if (layout(board, raw) !== map.layout)
			throw new Error('原图器件布局与配对标记不符');
		const view = new NativePage(map, board);
		view.raw = raw;
		if (!await view.tabOpen())
			throw new Error('未找到配对的仿真页');
		await verifyPairAnchors(view, context.items);
		if (!saved && (view.design.wires.length !== map.wires.length || sourceWireState(view) !== map.wireState))
			throw new Error('原图接线与配对标记不符');
		await view.rebuild();
		await recheck();
		return view;
	}
	catch (error) {
		if (error instanceof FlashUnavailable || error instanceof MissingSource)
			throw error;
		throw new Error(`${error instanceof Error ? error.message : '配对记录不可用'}，请回原图重新转换`);
	}
}
