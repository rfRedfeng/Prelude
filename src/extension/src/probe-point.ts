import type { Board, Point } from './board.ts';
import type { Simulation } from './session.ts';
import { WireFlow } from './wire-flow.ts';

export interface ProbePoint {
	key: string;
	title: string;
	voltageLabel: string;
	currentLabel: string;
	v: number | null;
	ma: number | null;
	vertical: boolean;
}

type Target = { key: string; a: Point; b: Point; net: string };
const indexes = new WeakMap<Board, Map<string, Target>>();
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const finite = (n?: number | null) => typeof n === 'number' && Number.isFinite(n) ? n : null;

// Cache only compiled sheet geometry. Neither solver readings nor graph vertex
// numbers (which change with route enumeration order) belong to a pinned key.
export function wireSegments(board: Board) {
	const cached = indexes.get(board);
	if (cached) return cached;
	const targets = new Map<string, Target>();
	function segment(net: string, a: Point, b: Point) {
		if (a.x > b.x || (a.x === b.x && a.y > b.y)) [a, b] = [b, a];
		const key = JSON.stringify(['wire', net, a.x, a.y, b.x, b.y]);
		targets.set(key, { key, net, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
	}
	try {
		for (const { net, steps, nodes } of new WireFlow(board).groups) {
			for (const { a, b } of steps) segment(net, a, b);
			// Unresolved loops still have a voltage, but no unique segment current.
			for (const a of nodes) for (const b of a.links) if (a.id < b.id) segment(net, a, b);
		}
	}
	catch { /* A malformed route disables wire hits, not component readings. */ }
	indexes.set(board, targets);
	return targets;
}

export function references(board: Board) {
	const nets = new Set<string>();
	for (const p of board.parts) for (const net of p.nets?.slice(1) ?? []) nets.add(net);
	for (const target of wireSegments(board).values()) nets.add(target.net);
	return ['GND', ...[...nets].filter(n => n && n !== 'GND' && !n.startsWith('\0')).sort()];
}

export function probeByKey(sim: Simulation, key: string, reference = 'GND'): ProbePoint | undefined {
	const target = wireSegments(sim.board).get(key);
	if (!target) return;
	const { net, a, b } = target;
	const { engine } = sim;
	const read = (ref: string) => engine && 'readVoltage' in engine ? finite(engine.readVoltage(net, ref)) : null;
	const ground = read('GND');
	const v = reference === 'GND' ? ground : read(reference);
	const arrow = a.x === b.x ? '↑' : a.y === b.y ? '→' : b.y > a.y ? '↗' : '↘';
	let ma: number | null = null;
	if (ground !== null || v !== null) {
		for (const flow of sim.visuals?.flows(true) ?? []) {
			if (flow.alarm || flow.net !== net) continue;
			if (same(flow.a, a) && same(flow.b, b)) ma = finite(flow.ma);
			else if (same(flow.a, b) && same(flow.b, a)) ma = finite(-flow.ma);
			else continue;
			break;
		}
	}
	return { key, title: '导线 · ' + net, vertical: a.x === b.x, voltageLabel: reference === 'GND' ? '对地电压' : '相对 ' + reference, currentLabel: '段平均电流 · ' + arrow + ' 为正', v, ma };
}

export function probePoint(sim: Simulation, x: number, y: number, reference = 'GND'): ProbePoint | undefined {
	if (!Number.isFinite(x) || !Number.isFinite(y)) return;
	let best = Infinity;
	let key: string | undefined;
	for (const target of wireSegments(sim.board).values()) {
		const { a, b } = target;
		const dx = b.x - a.x, dy = b.y - a.y;
		const length2 = dx * dx + dy * dy;
		const t = length2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length2)) : 0;
		const distance = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
		if (distance > 25 || distance > best + 1e-8) continue;
		// Neither a junction nor a crossing uniquely identifies a current.
		const endpoint = Math.min(t, 1 - t) ** 2 * length2 <= 1;
		key = endpoint || Math.abs(distance - best) <= 1e-8 ? undefined : target.key;
		best = distance;
	}
	return key === undefined ? undefined : probeByKey(sim, key, reference);
}
