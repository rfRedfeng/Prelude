import type { RuntimePart } from '../circuit/types.ts';
import type { Branch } from '../solver/solver.ts';

export type Path = Branch & { part: RuntimePart; from: number; to: number; path: string };
export function path(part: RuntimePart, from: number, to: number, r: number, name: string, drop = 0): Path {
	return { part, from, to, path: name, a: part.nets[from], b: part.nets[to], r, drop };
}

// TI NE555, SLFS022K, function table. Comparator inputs are high impedance.
// Output and discharge impedances are approximate, no propagation delay.
export class Timer555 {
	readonly part: RuntimePart;
	high = false;

	readonly paths: Path[];
	private readonly divider: Path[];
	private readonly switchable: boolean;
	private off = false;
	private readonly discharging: Path[];
	constructor(p: RuntimePart, switchable = false) {
		this.part = p;
		this.switchable = switchable;
		// Keep stable probe identities when the latch changes state.
		this.paths = [
			path(p, 8, 5, 5000, 'VCC → CONT'),
			path(p, 5, 1, 10000, 'CONT → GND'),
			path(p, 8, 3, 30, 'VCC → OUT', 1.3),
			path(p, 3, 1, 10, 'OUT → GND'),
			path(p, 7, 1, 7, 'DISCH → GND'),
		];
		const [upper, lower, , pullDown, discharge] = this.paths;
		this.divider = [upper, lower];
		this.discharging = [upper, lower, pullDown, discharge];
	}

	stamps() {
		return this.off || this.high ? this.divider : this.discharging;
	}

	// The high-level drop approximates sourcing under load. A raised OUT
	// cannot sink through that offset. Reverse junctions are not modelled.
	get pullUp() {
		return !this.off && this.high ? this.paths[2] : undefined;
	}

	update(v: ReadonlyMap<string, number>, floating: ReadonlySet<string>) {
		const { nets, ref } = this.part;
		const volts = (pin: number) => v.get(nets[pin])! - v.get(nets[1])!;
		if (this.switchable && (floating.has(nets[8]) || volts(8) < 4.5)) {
			const changed = !this.off;
			this.high = false;
			this.off = true;
			return changed;
		}
		const wake = this.off;
		this.off = false;
		if (floating.has(nets[1]) || floating.has(nets[8]) || Math.abs(v.get(nets[1])!) > 0.01 || volts(8) < 4.5 || volts(8) > 16)
			throw Error(ref + ' · NE555 需要 8 脚接 5V、1 脚接 GND');
		for (const pin of [2, 4, 6])
			if (floating.has(nets[pin])) throw Error(ref + ' · NE555 第 ' + pin + ' 脚悬空，请检查 TRIG、RESET、THRES');
		const before = this.high;
		if (volts(4) < 0.7) this.high = false;
		else if (volts(2) < volts(5) / 2) this.high = true;
		else if (volts(6) > volts(5)) this.high = false;
		return wake || before !== this.high;
	}
}
