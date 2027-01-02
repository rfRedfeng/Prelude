import type { Board, Point } from './board.ts';
import { canonicalNet } from '../../core/circuit/topology.ts';
import { routes } from './instrument-wires.ts';

interface Vertex extends Point {
	id: number;
	names: Set<string>;
	links: Set<Vertex>;
	supply: boolean;
}
interface Step { a: Vertex; b: Vertex; offset: number }
interface Group { net: string; nodes: Vertex[]; steps: Step[] }
export interface Flow { a: Point; b: Point; offset: number; ma: number; net: string; id: number; alarm: boolean }

// Display thresholds in mA. Do not turn the nodal solver's 1 pS reference
// into a direction arrow on an open rail. Keep full precision for KCL.
const readingFloorMa = 1e-6;
export const animationFloorMa = 0.005;

// Store charge, not sample counts. The last 20 complete 1 ms buckets cover
// two 100 Hz periods, even if all the GUI refreshes land on a falling edge.
// Every solver event participates. Memory stays bounded at high edge rates.
export class ChargeWindow {
	readonly sample: Float64Array;
	private area: Float64Array;
	private bins: Float64Array[];
	private index = 0;
	private count = 0;
	private at = 0;
	private boundary = 1000;
	private readonly restarted = new Map<number, number>();

	constructor(size: number) {
		this.sample = new Float64Array(size);
		this.area = new Float64Array(size);
		this.bins = Array.from({ length: 20 }, () => new Float64Array(size));
	}

	advance(us: number) {
		if (us < this.at || !Number.isFinite(us)) throw Error('电流采样时钟异常');
		if (us - this.at >= 21000) {
			const end = Math.floor(us / 1000) * 1000;
			for (const bin of this.bins) bin.set(this.sample);
			for (let i = 0; i < this.sample.length; i++) this.area[i] = this.sample[i] * (us - end);
			this.at = us;
			this.boundary = end + 1000;
			this.count = this.bins.length;
			return;
		}
		while (us > this.at) {
			const to = Math.min(this.boundary, us);
			for (let i = 0; i < this.sample.length; i++) this.area[i] += this.sample[i] * (to - this.at);
			this.at = to;
			if (to < this.boundary) break;
			const bin = this.bins[this.index];
			for (let i = 0; i < bin.length; i++) bin[i] = this.area[i] / 1000;
			this.area.fill(0);
			this.count = Math.min(this.count + 1, this.bins.length);
			this.index = (this.index + 1) % this.bins.length;
			this.boundary += 1000;
		}
	}

	// A manual contact change at a frozen clock starts a new visual
	// measurement only for the terminals and lamps that actually changed.
	// Other channels keep their complete PWM periods.
	restartChanged(previous: Float64Array) {
		for (let i = 0; i < this.sample.length; i++) {
			if (Math.abs(this.sample[i] - previous[i]) < 1e-6) continue;
			for (const bin of this.bins) bin[i] = 0;
			this.area[i] = 0;
			this.restarted.set(i, this.at);
		}
	}

	mean(i: number) {
		const since = this.restarted.get(i);
		if (since !== undefined) {
			if (this.at === since) return this.sample[i];
			// Until the first partial bucket has rolled out, divide by the
			// actual observed time, including the unfinished bucket.
			if (this.at < (Math.ceil(since / 1000) + this.bins.length) * 1000) {
				let charge = this.area[i];
				for (const bin of this.bins) charge += bin[i] * 1000;
				return charge / (this.at - since);
			}
			this.restarted.delete(i);
		}
		if (!this.count) return this.at > 0 ? this.area[i] / this.at : this.sample[i];
		let sum = 0;
		for (let j = 0; j < this.count; j++) sum += this.bins[j][i];
		return sum / this.count;
	}
}

// Only a physical endpoint or pin can create a T-junction. Coincident net
// labels never create a drawn edge. Refuse mixed nets and indeterminate
// loop currents; tree branches off a loop still have unique currents.
export class WireFlow {
	readonly pins = new Map<string, Map<number, number>>();
	readonly groups: Group[] = [];
	readonly size: number;
	private work: Float64Array;

	constructor(board: Board) {
		const points = new Map<string, Vertex>();
		function point(x: number, y: number, net: string) {
			const key = x + ',' + y;
			let v = points.get(key);
			if (!v) {
				v = { x, y, id: points.size, names: new Set(), links: new Set(), supply: false };
				points.set(key, v);
			}
			if (net && !net.startsWith('\0')) v.names.add(canonicalNet(net));
			return v;
		}
		const segments: [Vertex, Vertex][] = [];
		for (const wire of board.wires) {
			for (const [x, y, u, v] of routes(wire)) {
				if (x !== u || y !== v) segments.push([point(x, y, wire.net), point(u, v, wire.net)]);
			}
		}
		for (const p of board.parts) {
			const pins = new Map<number, number>();
			for (const pin of p.pins) {
				const index = Number(pin.number);
				const net = p.nets[index];
				if (net && !net.startsWith('\0')) pins.set(index, point(pin.x, pin.y, net).id);
			}
			this.pins.set(p.uid, pins);
		}
		for (const pad of board.powerPads ?? []) point(pad.x, pad.y, pad.net).supply = true;
		this.size = points.size;
		this.work = new Float64Array(points.size);
		const all = [...points.values()];
		for (const [a, b] of segments) {
			const dx = b.x - a.x, dy = b.y - a.y;
			const line = all.filter(p => (p.x - a.x) * (p.x - b.x) <= 0 && (p.y - a.y) * (p.y - b.y) <= 0
				&& (p.x - a.x) * dy === (p.y - a.y) * dx).sort((p, q) => (p.x - q.x) * dx + (p.y - q.y) * dy);
			for (let i = 1; i < line.length; i++) {
				line[i - 1].links.add(line[i]);
				line[i].links.add(line[i - 1]);
			}
		}
		const seen = new Set<Vertex>();
		for (const start of all) {
			if (seen.has(start) || !start.links.size) continue;
			const names = new Set<string>();
			const nodes = [start];
			seen.add(start);
			for (const p of nodes) {
				for (const name of p.names) names.add(name);
				for (const q of p.links) {
					if (seen.has(q)) continue;
					seen.add(q);
					nodes.push(q);
				}
			}
			if (names.size !== 1) continue;
			const steps: Step[] = [];
			const leaves = nodes.filter(n => !n.supply && n.links.size === 1);
			for (const a of leaves) {
				const b = a.links.values().next().value;
				if (!b) continue;
				steps.push({ a, b, offset: 0 });
				a.links.delete(b);
				b.links.delete(a);
				if (!b.supply && b.links.size === 1) leaves.push(b);
			}
			// Equal-current segments keep the same phase through bends.
			const distance = new Map<Vertex, number>();
			for (let i = steps.length - 1; i >= 0; i--) {
				const step = steps[i], { a, b } = step;
				step.offset = (distance.get(b) ?? 0) + Math.hypot(a.x - b.x, a.y - b.y);
				distance.set(a, step.offset);
			}
			this.groups.push({ net: [...names][0], nodes, steps });
		}
	}

	read(charge: ChargeWindow, alarms: ReadonlySet<string>, includeSmall = false) {
		const flows: Flow[] = [];
		for (const { nodes, steps, net } of this.groups) {
			let sum = 0;
			for (const p of nodes) sum += this.work[p.id] = charge.mean(p.id);
			const alarm = alarms.has(net);
			if (!alarm && Math.abs(sum) > 0.001 && !nodes.some(p => p.supply)) continue;
			for (const { a, b, offset } of steps) {
				const ma = this.work[a.id];
				this.work[b.id] += ma;
				if (alarm || Math.abs(ma) >= (includeSmall ? readingFloorMa : animationFloorMa)) flows.push({ a, b, offset, ma, net, id: a.id, alarm });
			}
		}
		return flows;
	}
}
