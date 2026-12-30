import type { Component, SymbolInstance, Wire } from './board.ts';
import { routes } from './instrument-wires.ts';

type XY = [number, number];
type Segment = [XY, XY];
interface Pad { point: XY; net?: string; label: string }

// Keep supply stubs separate: each of their free ends becomes a real source or ground.
const supply = /^(?:[a-z]*gnd\d*|[ad]?v(?:cc|dd|ss|ee|bat|ref|bus)\w*|[+-]?\d+(?:\.\d+)?v\d*)$/i;
const same = (a: XY, b: XY) => a[0] === b[0] && a[1] === b[1];
const on = (p: XY, [a, b]: Segment) => p.every((v, i) => v >= Math.min(a[i], b[i]) && v <= Math.max(a[i], b[i]));
const touches = (s: Segment, t: Segment) => s.some(p => on(p, t)) || t.some(p => on(p, s));
// Inclusive even for interior crossings. The new trace must not depend on
// the editor's choice of whether to create a junction at a crossing.
function intersects([a, b]: Segment, [c, d]: Segment) {
	return a.every((_, i) => Math.max(a[i], b[i]) >= Math.min(c[i], d[i])
		&& Math.max(c[i], d[i]) >= Math.min(a[i], b[i]));
}

function segments(w: Wire): Segment[] {
	return routes(w).map(([x, y, u, v]) => {
		if (x !== u && y !== v)
			throw new Error(`${w.net} 补线只支持水平或竖直线段`);
		return [[x, y], [u, v]];
	});
}

function verify(name: string, edges: Segment[], pads: Pad[]) {
	// A wire containing two islands is not a physical connection. A T joint
	// requires an endpoint, as in coordinator.ts.
	const reached = new Set([edges[0]]);
	for (const s of reached) {
		for (const t of edges) {
			if (touches(s, t))
				reached.add(t);
		}
	}
	if (reached.size !== edges.length)
		throw new Error(`${name} 原导线含断开的线段，请核对原图`);
	let confirmed = false;
	for (const { point, net, label } of pads) {
		if (!edges.some(s => on(point, s)))
			continue;
		if (net !== name || !edges.some(s => s.some(p => same(p, point))))
			throw new Error(`${name} 与 ${label} 的引脚网表或导线端点不一致`);
		confirmed = true;
	}
	if (!confirmed)
		throw new Error(`${name} 存在无原图引脚可核对的网标，请先连接器件`);
}

function bounds(points: XY[], margin: number): Segment {
	const axis = (i: number) => {
		const coords = points.map(p => p[i]);
		return [Math.min(...coords) - margin, Math.max(...coords) + margin];
	};
	const [l, r] = axis(0);
	const [b, t] = axis(1);
	return [[l, b], [r, t]];
}

// Try direct, L and perimeter paths. A further sideways escape lets a
// labelled stub turn around a chip even if a rail blocks the first bend.
function* paths(a: XY, b: XY, perimeter: Segment): Generator<XY[]> {
	const [x, y] = a;
	const [u, v] = b;
	if (x === u || y === v)
		yield [a, b];
	yield [a, [x, v], b];
	yield [a, [u, y], b];
	for (const [side, lane] of perimeter) {
		yield [a, [x, lane], [u, lane], b];
		yield [a, [side, y], [side, v], b];
		for (const offset of [-45, 45, -70, 70]) {
			yield [a, [x + offset, y], [x + offset, lane], [u, lane], b];
			yield [a, [x, lane], [u + offset, lane], [u + offset, v], b];
			yield [a, [x, y + offset], [side, y + offset], [side, v], b];
			yield [a, [side, y], [side, v + offset], [u, v + offset], b];
		}
	}
}

// An extension may touch a previous segment only at its chosen start/end.
function meetsOnlyAt(s: Segment, t: Segment, at: XY) {
	if (!on(at, s) || !on(at, t))
		return false;
	return s.every(p => same(p, at) || !on(p, t)) && t.every(p => same(p, at) || !on(p, s));
}

function bridge(name: string, left: Segment[], right: Segment[], blocks: Segment[], rim: Segment) {
	if (left.some(s => right.some(t => touches(s, t))))
		return [];
	let cost = Infinity;
	let best: Segment[] | undefined;
	for (const start of left.flat()) {
		for (const end of right.flat()) {
			for (const path of paths(start, end, rim)) {
				const lines = path.slice(1).map((p, i): Segment => [path[i], p]);
				const score = lines.reduce((n, [a, b]) => n + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + 15, 0);
				if (score >= cost || lines.some(([a, b]) => same(a, b)))
					continue;
				if (lines.some((s, i) => blocks.some(t => intersects(s, t))
					|| (i > 1 && lines.slice(0, i - 1).some(t => intersects(s, t)))
					|| left.some(t => intersects(s, t) && !(i === 0 && meetsOnlyAt(s, t, start)))
					|| right.some(t => intersects(s, t) && !(i === lines.length - 1 && meetsOnlyAt(s, t, end))))) {
					continue;
				}
				best = lines;
				cost = score;
			}
		}
	}
	if (!best)
		throw new Error(`${name} 无法避开其他导线、引脚或器件，请在原图中直接接通同名信号`);
	return best;
}

/** Materialise separate, pin-confirmed labels as a single continuous wire on the simulation copy. */
export function connectNamedSignals(wires: Wire[], symbols: SymbolInstance[], components: Record<string, Component>): Wire[] {
	const groups = new Map<string, number[]>();
	for (const [i, wire] of wires.entries()) {
		const name = wire.net;
		if (wire.supply || !name?.trim() || /^[\0$]/.test(name) || supply.test(name.trim()))
			continue;
		const group = groups.get(name) ?? [];
		group.push(i);
		groups.set(name, group);
	}
	const split = [...groups.entries()].filter(([, group]) => group.length > 1);
	if (!split.length)
		return wires.slice();
	const pads: Pad[] = [];
	const bodies: Segment[] = [];
	for (const symbol of symbols) {
		const info = Object.values(components[symbol.uid]?.pinInfoMap ?? {});
		const pins: XY[] = [];
		for (const pin of symbol.pins) {
			const point: XY = [pin.x, pin.y];
			const matches = info.filter(p => String(p.number) === String(pin.number));
			pads.push({ point, net: matches.length === 1 ? matches[0].net : undefined, label: `${symbol.ref}.${pin.number}` });
			pins.push(point);
		}
		// Use the pin envelope as a keep-out. Leave terminal edges accessible
		// and give two-pin passives thickness across their narrow axis.
		if (pins.length > 1) {
			const [lo, hi] = bounds([...pins, [symbol.x, symbol.y]], 0);
			for (const i of [0, 1]) {
				const inset = hi[i] - lo[i] > 6 ? 2 : -7;
				lo[i] += inset;
				hi[i] -= inset;
			}
			bodies.push([lo, hi]);
		}
	}
	const physical = new Map(wires.map((w, i) => [i, segments(w)]));
	const rim = bounds([...physical.values()].flat(2).concat(pads.map(p => p.point)), 30);
	const joinedAt = new Set<number>();
	for (const [name, group] of split) {
		const islands = group.map(i => physical.get(i)!);
		const avoid = [...physical.entries()].filter(([i]) => !group.includes(i)).flatMap(([, lines]) => lines);
		for (const lines of islands) {
			verify(name, lines, pads);
			if (lines.some(s => avoid.some(t => touches(s, t))))
				throw new Error(`${name} 与其他网络共享线段或端点，请核对原图`);
		}
		const otherPads = pads.filter(p => p.net !== name || !islands.some(lines => lines.some(s => on(p.point, s))));
		const blocks = [...bodies, ...avoid, ...otherPads.map(({ point }): Segment => [point, point])];
		const joined = islands[0].slice();
		for (let i = 1; i < islands.length; i++) {
			const lines = islands[i];
			const added = bridge(name, joined, lines, [...blocks, ...islands.slice(i + 1).flat()], rim);
			joined.push(...lines, ...added);
		}
		joinedAt.add(group[0]);
		physical.set(group[0], joined);
		for (const i of group.slice(1))
			physical.delete(i);
	}
	return [...physical].map(([i, lines]) => joinedAt.has(i)
		? { ...wires[i], line: lines.map(s => s.flat()) }
		: wires[i]);
}
