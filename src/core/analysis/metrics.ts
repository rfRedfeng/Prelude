// Signals are on the solver clock. Weight held levels by elapsed time, not
// by how often an unrelated bus or processor happened to wake the solver.
export type Level = number | null;
export interface Point {
	us: number;
	v: Level;
	ma?: Level;
	drive?: Level;
	target?: number;
	feedback?: number;
	duty?: number;
	saturated?: boolean;
	value?: number;
}

export function response(points: Point[], target: number, band: number, start = points[0]?.us, truncated = false) {
	const rows = points.filter(p => p.us >= start);
	const last = rows.at(-1);
	if (rows.length < 3 || !last || rows.some(p => p.v == null))
		return { state: 'unknown', reason: '至少需要三个连续有效采样点' };
	const volts = rows.map(p => p.v!);
	const min = Math.min(...volts), max = Math.max(...volts);
	const below = volts.findIndex(v => v === min), above = volts.findIndex(v => v === max);
	let entered = -1, sign = 0, crossings = 0, gap = 0;
	for (const [i, v] of volts.entries()) {
		if (i) gap = Math.max(gap, rows[i].us - rows[i - 1].us);
		const side = v > target + band ? 1 : v < target - band ? -1 : 0;
		if (side) {
			if (sign && side !== sign) crossings++;
			sign = side;
			entered = -1;
		}
		else if (entered < 0) entered = i;
	}
	const settled = entered >= 0 && rows.length - entered >= 3;
	const tail = volts.slice(Math.max(entered, volts.length - Math.max(3, Math.ceil(volts.length / 10))));
	return {
		state: settled ? 'in-band' : 'unsettled', min, max, minUs: rows[below].us, maxUs: rows[above].us,
		overshoot: Math.max(0, max - target), sag: Math.max(0, target - min), maxGapUs: gap,
		recoveryUs: settled && !truncated ? rows[entered].us - start : null,
		steadyError: settled ? tail.reduce((s, v) => s + v, 0) / tail.length - target : null,
		oscillating: !settled && crossings >= 4, crossings, truncated,
		saturated: rows.slice(-3).every(p => p.saturated ?? (p.duty != null && (p.duty <= 0 || p.duty >= 100))),
	};
}

export class PulseMeter {
	private prev?: { us: number; high: boolean; ma: Level };
	private rise?: number;
	private highUs = 0;
	private charge = 0;
	private valid = true;
	private periods: { us: number; highUs: number; charge: Level }[] = [];
	private lastEdge?: number;
	private maxMa?: number;
	private limit: number;
	constructor(threshold: number) { this.limit = threshold; }

	push(us: number, drive: Level, ma: Level) {
		const prev = this.prev;
		if (drive === null) {
			this.prev = this.rise = undefined;
			this.periods = [];
			this.lastEdge = undefined;
			return;
		}
		if (ma != null) this.maxMa = Math.max(this.maxMa ?? 0, Math.abs(ma));
		const high = drive >= this.limit;
		if (prev) {
			const dt = us - prev.us;
			if (high !== prev.high) this.lastEdge = us;
			if (prev.high) this.highUs += dt;
			if (prev.ma == null && dt > 0) this.valid = false;
			else this.charge += (prev.ma ?? 0) * dt;
			if (high && !prev.high) {
				if (this.rise != null && us > this.rise) {
					this.periods.push({ us: us - this.rise, highUs: this.highUs, charge: this.valid ? this.charge : null });
					if (this.periods.length > 16) this.periods.shift();
				}
				this.rise = us;
				this.charge = this.highUs = 0;
				this.valid = true;
			}
		}
		this.prev = { us, high, ma };
	}

	read() {
		const us = this.periods.reduce((s, p) => s + p.us, 0);
		const period = us / this.periods.length;
		const live = !!us && this.prev && this.lastEdge != null && this.prev.us - this.lastEdge < 2 * period;
		return {
			cycles: this.periods.length, lastEdgeUs: this.lastEdge, peakMa: this.maxMa,
			hz: live ? 1e6 / period : null,
			duty: live ? 100 * this.periods.reduce((s, p) => s + p.highUs, 0) / us : null,
			meanMa: live && this.periods.every(p => p.charge !== null) ? this.periods.reduce((s, p) => s + p.charge!, 0) / us : null,
		};
	}
}
