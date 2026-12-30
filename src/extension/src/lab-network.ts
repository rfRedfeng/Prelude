import type { Wire } from './board.ts';
import { routes } from './instrument-wires.ts';

// Use editor coordinates, never names, to join physical terminals. A crossing
// without an endpoint isn't a junction. Disconnected spans cannot share a
// node just because the editor gave their parent the same id.
export function labNetwork(input: Wire[]) {
	const lines = input.flatMap(routes);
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
	const byRoot = new Map<number, number>();
	const wires: { net: string; line: number[][] }[] = [];
	for (const [i, line] of lines.entries()) {
		const r = root(i);
		if (!byRoot.has(r)) {
			byRoot.set(r, wires.length);
			wires.push({ net: `wire-${wires.length}`, line: [] });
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
	return {
		wires,
		power(x: number, y: number, net: 'GND' | '3V3', ref: string) {
			const i = index(x, y);
			if (i === undefined)
				throw new Error(`${ref} 电源端未接线`);
			if (!wires[i].net.startsWith('wire-') && wires[i].net !== net)
				throw new Error(`${ref} 电源与地短路`);
			wires[i].net = net;
		},
		net(x: number, y: number) {
			const i = index(x, y);
			return i === undefined ? '' : wires[i].net;
		},
	};
}

export async function readLabWires() {
	const api = eda.sch_PrimitiveWire;
	const listed = await api.getAll();
	const byId = new Map(listed.map(w => [w.getState_PrimitiveId(), w]));
	const ids = new Set(await api.getAllPrimitiveId?.() ?? []);
	// Pro 4.1.128 may omit every SimulIDE wire from the ordinary list.
	// A Relevance parent suggests an id only. get() supplies actual geometry.
	const attrs = await eda.sch_PrimitiveAttribute.getAll();
	const candidates = new Set(attrs.filter(a => a.getState_Key() === 'Relevance').map(a => a.getState_ParentPrimitiveId()).filter(Boolean));
	const missing = [...new Set([...ids, ...candidates])].filter(id => !byId.has(id));
	if (missing.length) {
		for (const wire of await api.get(missing) ?? []) {
			if (wire && missing.includes(wire.getState_PrimitiveId()))
				byId.set(wire.getState_PrimitiveId(), wire);
		}
	}
	if (missing.some(id => !byId.has(id)))
		throw new Error('导线无法完整回读，请确认仿真图已保存');
	return byId;
}
