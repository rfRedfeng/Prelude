import type { Wire } from './board.ts';
import { routes } from './instrument-wires.ts';

// First join explicit endpoints. Only a name read from a native wire
// marker can then join separate local stretches of the same sheet.
export function labNetwork(input: (Pick<Wire, 'line'> & { label?: string })[], flags: { x: number; y: number; name: string }[] = []) {
	const labels: { index: number; name: string }[] = [];
	const lines: number[][] = [];
	for (const wire of input) {
		const name = wire.label?.trim();
		if (name)
			labels.push({ index: lines.length, name });
		for (const span of routes(wire))
			lines.push(span);
	}
	const points = new Map<string, number>();
	const parents = lines.map((_, i) => i);
	const key = (x: number, y: number) => `${x},${y}`;
	function root(i: number) {
		while (parents[i] !== i) {
			parents[i] = parents[parents[i]];
			i = parents[i];
		}
		return i;
	}
	const vertical = new Map<number, number[]>();
	const horizontal = new Map<number, number[]>();
	for (const [i, [a, b, c, d]] of lines.entries()) {
		if (a !== c && b !== d)
			throw new Error('仿真图暂不支持斜向导线');
		const map = a === c ? vertical : horizontal;
		const axis = a === c ? a : b;
		const group = map.get(axis) ?? [];
		group.push(i);
		map.set(axis, group);
	}
	function hits(x: number, y: number) {
		return [...(vertical.get(x) ?? []), ...(horizontal.get(y) ?? [])].filter((i) => {
			const [a, b, c, d] = lines[i];
			return x >= Math.min(a, c) && x <= Math.max(a, c) && y >= Math.min(b, d) && y <= Math.max(b, d);
		});
	}
	for (const [i, [a, b, c, d]] of lines.entries()) {
		for (const [x, y] of [[a, b], [c, d]]) {
			const point = key(x, y);
			if (points.has(point))
				continue;
			points.set(point, i);
			for (const j of hits(x, y))
				parents[root(j)] = root(i);
		}
	}
	// A native netflag joins actual vertices by name. It cannot supply
	// a voltage by itself, even when the flag is named GND or 3V3.
	for (const flag of flags) {
		const index = points.get(key(flag.x, flag.y));
		const name = flag.name.trim();
		if (index === undefined || !name)
			throw new Error('网络标记缺少名称或未连接到导线端点');
		labels.push({ index, name });
	}
	const byLabel = new Map<string, number>();
	for (const { index, name } of labels) {
		const first = byLabel.get(name);
		if (first === undefined)
			byLabel.set(name, index);
		else
			parents[root(index)] = root(first);
	}
	const names = new Map<number, string>();
	for (const [name, i] of byLabel) {
		const r = root(i);
		const prior = names.get(r);
		if (prior && prior !== name)
			throw new Error(`导线上存在两个网络标记 ${prior}、${name}`);
		names.set(r, name);
	}
	// GND and 3V3 are solver rails only when a real source or ground is on the net.
	const named = new Set(byLabel.keys());
	let sequence = 0;
	function newNet(r: number) {
		const name = names.get(r);
		if (name && name !== 'GND' && name !== '3V3')
			return name;
		let candidate: string;
		do candidate = `wire-${sequence++}`; while (named.has(candidate));
		return candidate;
	}
	const byRoot = new Map<number, number>();
	const wires: { net: string; line: number[][] }[] = [];
	for (const [i, line] of lines.entries()) {
		const r = root(i);
		if (!byRoot.has(r)) {
			byRoot.set(r, wires.length);
			wires.push({ net: newNet(r), line: [] });
		}
		wires[byRoot.get(r)!].line.push(line);
	}
	function index(x: number, y: number) {
		const node = points.get(key(x, y));
		if (node !== undefined)
			return byRoot.get(root(node));
		const nodes = new Set(hits(x, y).map(root));
		if (nodes.size > 1)
			throw new Error(`引脚位于未连接的交叉点，请明确接点 ${key(x, y)}`);
		return nodes.size ? byRoot.get([...nodes][0]) : undefined;
	}
	const powerNets = new Map<number, string>();
	return {
		wires,
		power(x: number, y: number, net: 'GND' | '3V3', ref: string) {
			const i = index(x, y);
			if (i === undefined)
				throw new Error(`${ref} 电源端未接线`);
			if (powerNets.has(i) && powerNets.get(i) !== net)
				throw new Error(`${ref} 电源与地短路`);
			powerNets.set(i, net);
			wires[i].net = net;
		},
		net(x: number, y: number) {
			const i = index(x, y);
			return i === undefined ? '' : wires[i].net;
		},
	};
}

export async function readLabWires(nonWires = new Set<string>()) {
	const api = eda.sch_PrimitiveWire;
	const listed = await api.getAll();
	const byId = new Map(listed.map(w => [w.getState_PrimitiveId(), w]));
	const ids = new Set(await api.getAllPrimitiveId?.() ?? []);
	// Pro 4.1.128 may omit every SimulIDE wire from the ordinary list.
	// A Relevance parent suggests an id only. get() supplies actual geometry.
	const attrs = await eda.sch_PrimitiveAttribute.getAll();
	// Netflags also have Relevance attributes in online Pro 4.1.128.
	// Exclude confirmed component IDs only, never unknown wire IDs.
	const candidates = new Set(attrs.filter(a => a.getState_Key() === 'Relevance').map(a => a.getState_ParentPrimitiveId()).filter(id => id && !nonWires.has(id)));
	const missing = [...new Set([...ids, ...candidates])].filter(id => !byId.has(id));
	if (missing.length) {
		const batch = await api.get(missing);
		for (const wire of batch ?? []) {
			if (wire && missing.includes(wire.getState_PrimitiveId()))
				byId.set(wire.getState_PrimitiveId(), wire);
		}
		// A saved online SimulIDE page can return undefined for array reads
		// while each wire is readable individually. Never infer a missing wire.
		for (const id of missing) {
			if (!byId.has(id)) {
				const wire = await api.get(id);
				if (wire?.getState_PrimitiveId?.() === id)
					byId.set(id, wire);
			}
		}
	}
	if (missing.some(id => !byId.has(id)))
		throw new Error('导线无法完整回读，请确认仿真图已保存');
	return byId;
}
