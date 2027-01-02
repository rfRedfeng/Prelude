import { decode } from '../measurement/decode.mjs';
import type { Level } from './metrics.ts';

export interface BusOptions {
	protocol?: 'i2c' | 'spi' | 'uart';
	baud?: number;
	mode?: number;
	cs?: string;
	threshold: number;
	timeoutUs?: number;
}

// Store threshold transitions only. Do not re-decode unless a report is requested.
export class Communication {
	private rows: Level[][] = [];
	private options: BusOptions;
	private end = 0;
	private clipped = false;
	constructor(options: BusOptions) { this.options = options; }
	push(us: number, data: Level, clock: Level, cs: Level) {
		const ps = Math.round(us * 1e6);
		const { threshold, protocol } = this.options;
		const prev = this.rows.at(-1);
		const change = (before: Level, after: Level) => before == null || after == null
			? before !== after : (before >= threshold) !== (after >= threshold);
		this.end = ps;
		if (prev && !change(prev[1], data) && (protocol === 'uart' || !change(prev[2], clock)) && !change(prev[3], cs)) return;
		if (prev && prev[0] === ps) this.rows.pop();
		if (this.rows.length >= 8192) {
			this.rows.splice(0, 2048);
			this.clipped = true;
		}
		this.rows.push([ps, data, clock, cs]);
	}
	read() {
		const { protocol, baud = 115200, mode = 0, threshold, cs, timeoutUs } = this.options;
		const frames = decode(this.rows, this.end, { protocol, x:1, y:2, cs:cs ? 3 : 0, baud, mode, threshold }) as
			{ a:number; b:number; read?:boolean; label:string; check:string; data:string }[];
		const result = frames.map(f => ({
			us:f.a / 1e6, endUs:f.b / 1e6, label:f.label, data:f.data.slice(0, 128), check:f.check.slice(0, 96),
			error: protocol === 'i2c' ? f.check.startsWith('N') || (f.read ? f.check.trim().slice(0, -1) : f.check).includes('N')
				: f.check.includes('错误'),
		}));
		const idleUs = (this.end - (frames.at(-1)?.b ?? this.rows[0]?.[0] ?? this.end)) / 1e6;
		return { protocol, count: result.length, errors: result.filter(f => f.error).length, idleUs,
			timeout: timeoutUs !== undefined && idleUs > timeoutUs, clipped: this.clipped, frames: result.slice(-48) };
	}
}
