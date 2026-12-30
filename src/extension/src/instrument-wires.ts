import type { Wire } from './board.ts';

function check<T>(value: T, message: string): asserts value is NonNullable<T> {
	if (!value)
		throw new Error(message);
}

export function routes(w: Pick<Wire, 'line'> & Partial<Pick<Wire, 'net'>>) {
	const flat = w.line.flat();
	check(flat.length && flat.length % 4 === 0 && flat.every(Number.isFinite), '导线端点不完整');
	return Array.from({ length: flat.length / 4 }, (_, i) => flat.slice(4 * i, 4 * i + 4));
}

// The editor may reverse segment endpoints and merge adjoining straight
// segments when the same wire is recreated. Compare covered intervals per net.
export function canonicalWire(w: Wire) {
	const groups = new Map<string, number[][]>();
	for (const [x, y, u, v] of routes(w)) {
		check(x === u || y === v, '暂不支持斜向导线');
		const axis = x === u ? `V${x}` : `H${y}`;
		const spans = groups.get(axis) ?? [];
		spans.push((x === u ? [y, v] : [x, u]).sort((a, b) => a - b));
		groups.set(axis, spans);
	}
	const result: string[] = [];
	for (const [axis, spans] of groups) {
		const merged: number[][] = [];
		for (const span of spans.sort((a, b) => a[0] - b[0])) {
			const prior = merged.at(-1);
			if (prior && span[0] <= prior[1])
				prior[1] = Math.max(prior[1], span[1]);
			else merged.push(span);
		}
		result.push(axis + JSON.stringify(merged));
	}
	return JSON.stringify([w.net, result.sort()]);
}

// The same source drawing can enumerate its wires in a different order after
// import. Restore the saved order only when every named route matches exactly.
export function savedWireOrder<T extends Wire>(wires: T[], ids: string[], state: string) {
	if (wires.length !== ids.length)
		return wires;
	const saved = new Map<string, string>(JSON.parse(state));
	const byRoute = new Map(wires.map(wire => [canonicalWire(wire), wire]));
	if (saved.size !== wires.length || byRoute.size !== wires.length)
		return wires;
	const ordered = ids.map((id) => byRoute.get(saved.get(id) ?? ''));
	if (ordered.every(wire => wire !== undefined) && new Set(ordered).size === wires.length)
		return ordered;
	return wires;
}

// A user can move a high-impedance probe away from a pad. Accept only
// dangling paths ending at verified instrument pins. Pruning those paths
// must reproduce every original segment. The solver still gets the full
// observed wire, and coordinate() rechecks connectivity and device pins.
export function matchesMeterLeads(expected: Wire, observed: Wire, tips: string[]) {
	const original = canonicalWire(expected);
	if (canonicalWire(observed) === original)
		return true;
	const base = routes(expected);
	const actual = routes(observed);
	const on = (x: number, y: number, [a, b, c, d]: number[]) =>
		x >= Math.min(a, c) && x <= Math.max(a, c) && y >= Math.min(b, d) && y <= Math.max(b, d);
	for (const tip of tips) {
		let [x, y] = tip.split(',').map(Number);
		while (!base.some(s => on(x, y, s))) {
			const branches = actual.filter(s => on(x, y, s));
			if (branches.length !== 1)
				break;
			const edge = branches[0];
			if (edge[0] === x && edge[1] === y)
				[x, y] = edge.slice(2);
			else if (edge[2] === x && edge[3] === y)
				[x, y] = edge;
			else break;
			actual.splice(actual.indexOf(edge), 1);
		}
	}
	return actual.length > 0 && canonicalWire({ line: actual, net: observed.net }) === original;
}

// Pro 4.1 may replace an existing wire ID when a branch is drawn or undone.
// On SimulIDE pages the two bulk wire APIs may also return empty arrays.
// The Relevance attributes identify candidate parents. Only the wire API,
// not these attributes or a matching net label, establishes connectivity.
export async function instrumentWires(ids: string[], expected: Wire[], tips: string[], returns: Set<string>) {
	const api = eda.sch_PrimitiveWire;
	const direct = (await api.get(ids) ?? []).filter(Boolean);
	let listed = await api.getAll();
	if (!listed.length && tips.length) {
		const attrs = await eda.sch_PrimitiveAttribute.getAll();
		const parents = [...new Set(attrs.filter(a => a.getState_Key() === 'Relevance').map(a => a.getState_ParentPrimitiveId()).filter(Boolean))];
		if (parents.length)
			listed = (await api.get(parents) ?? []).filter(Boolean);
	}
	const byId = new Map(direct.map(w => [w.getState_PrimitiveId(), w]));
	for (const w of listed) {
		const id = w.getState_PrimitiveId();
		if (!ids.includes(id) && !w.getState_Net()) {
			const a = w.getState_Line().flat();
			// An OSC return directly on its ground has a zero-length join.
			if (a.length === 4 && a[0] === a[2] && a[1] === a[3] && returns.has(`${a[0]},${a[1]}`))
				continue;
		}
		byId.set(id, w);
	}
	check(byId.size === ids.length, '目标图导线集合已变，请检查悬空、短接和额外导线');
	const missing = ids.filter(id => !byId.has(id));
	if (missing.length) {
		check(tips.length && ids.length === expected.length, '目标图缺少导线，请重新转换');
		const candidates = [...byId.values()].filter(w => !ids.includes(w.getState_PrimitiveId()));
		const used = new Set<string>();
		for (const id of missing) {
			const original = expected[ids.indexOf(id)];
			const matched = candidates.filter(w => matchesMeterLeads(original, { line: w.getState_Line(), net: w.getState_Net() }, tips));
			check(matched.length === 1 && !used.has(matched[0].getState_PrimitiveId()), '导线重建后无法唯一还原原图，请核对仪器接线');
			used.add(matched[0].getState_PrimitiveId());
			byId.set(id, matched[0]);
		}
	}
	return ids.map(id => byId.get(id)!);
}
