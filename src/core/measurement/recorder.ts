// No device, pin functions, firmware events or protocol metadata enter the recorder.
// Rows are absolute picoseconds followed by D0..D3 in volts relative to the black clip.
export interface Clip {
	channel: string;
	net: string;
	label: string;
}
export type Row = [number, ...(number | null)[]];
interface RecordSet {
	id: number;
	start: number;
	end: number;
	full: boolean;
	done: boolean;
	channels: Clip[];
	rows: Row[];
}
const capacity = 65536;
const slot = (c: Clip) => Number(c.channel[1]) + 1;

export class Recorder {
	private inputs: Clip[] = [];
	private reference = '';
	private last?: Row;
	private recent: Row[] = [];
	private trace?: RecordSet;
	private serial = 0;
	private armed = 0;
	private active = false;
	private now = 0;

	reset() {
		this.armed = this.now = 0;
		this.active = false;
		this.last = this.trace = undefined;
		this.recent = [];
		this.inputs = [];
	}

	begin(clips: Clip[]) {
		const duration = this.armed;
		this.reset();
		if (!clips.length)
			return;
		const ref = clips.find(c => c.channel === 'GND');
		const inputs = clips.filter(c => /^D[0-3]$/.test(c.channel));
		if (!ref || !inputs.length || new Set(clips.map(c => c.channel)).size !== clips.length || inputs.length + 1 !== clips.length)
			throw new Error('请连接逻辑分析仪的 GND 和至少一根信号探头');
		this.reference = ref.net;
		this.inputs = inputs.map(c => ({ ...c }));
		this.active = true;
		if (duration)
			this.request(duration);
	}

	request(ms: number) {
		if (!Number.isInteger(ms) || ms < 0 || ms > 5000)
			throw new Error('采集时长无效');
		this.armed = 0;
		if (!ms) {
			if (this.trace && !this.trace.done)
				this.finish();
			return;
		}
		if (!this.active) {
			this.armed = ms;
			return;
		}
		this.trace = {
			id: ++this.serial,
			start: this.now,
			end: this.now + ms * 1e9,
			full: false,
			done: false,
			channels: this.inputs,
			rows: this.last ? [[this.now, ...this.last.slice(1)]] : [],
		};
	}

	observe(ps: number, nodes: ReadonlyMap<string, number>, floating?: ReadonlySet<string>) {
		if (!this.active)
			return;
		const ref = nodes.get(this.reference);
		if (!Number.isFinite(ref) || floating?.has(this.reference))
			throw new Error('逻辑分析仪缺少参考地');
		const prev = this.last;
		let row: Row | undefined = prev ? undefined : [ps, null, null, null, null];
		for (const c of this.inputs) {
			const v = nodes.get(c.net);
			const value = Number.isFinite(v) && !floating?.has(c.net) ? v! - ref! : null;
			const i = slot(c);
			if (prev && prev[i] === value)
				continue;
			row ??= [ps, ...prev!.slice(1)];
			row[i] = value;
		}
		const trace = this.trace;
		if (row) {
			if (prev?.[0] === ps)
				this.recent.pop();
			this.recent.push(row);
			if (this.recent.length > 512)
				this.recent = this.recent.slice(-256);
			this.last = row;
			if (trace && !trace.done && ps >= trace.start && ps <= trace.end) {
				if (trace.rows.at(-1)?.[0] === ps)
					trace.rows.pop();
				trace.rows.push(row);
				if (trace.rows.length === capacity) {
					trace.full = true;
					trace.end = ps;
					trace.done = true;
				}
			}
		}
		this.advance(ps);
	}

	advance(ps: number) {
		if (!this.active)
			return;
		this.now = ps;
		if (this.trace && ps >= this.trace.end)
			this.trace.done = true;
	}

	private finish() {
		if (!this.trace || this.trace.done)
			return;
		this.trace.end = Math.min(this.now, this.trace.end);
		this.trace.done = true;
	}

	stop() {
		this.finish();
		this.active = false;
	}

	status(preview = true) {
		const t = this.trace;
		return {
			now: this.now,
			armed: this.armed,
			recent: preview ? this.recent.slice(-256).map(row => [...row] as Row) : [],
			segment: t && { id: t.id, count: t.rows.length, start: t.start, end: t.end, full: t.full, done: t.done, channels: t.channels.map(c => ({ ...c })) },
		};
	}

	chunk(id: number, index: number) {
		const t = this.trace;
		if (t?.id === id && t.done && Number.isInteger(index) && index >= 0 && index < 128)
			return { index, id, rows: t.rows.slice(index * 512, (index + 1) * 512).map(row => [...row] as Row) };
	}

	export(id: number, format: 'vcd' | 'csv', threshold: number) {
		const t = this.trace;
		if (!t || t.id !== id || !t.done || !t.rows.length)
			throw new Error('请先完成采集');
		const lines: string[] = [];
		const channels = t.channels;
		if (format === 'csv') {
			lines.push(['time_ps', ...channels.map(c => `${c.channel}_V`)].join(','));
			for (const row of t.rows)
				lines.push([row[0], ...channels.map(c => row[slot(c)])].join(','));
			if (t.rows.at(-1)![0] !== t.end)
				lines.push([t.end, ...channels.map(c => t.rows.at(-1)![slot(c)])].join(','));
			return new Blob([lines.join('\n'), '\n'], { type: 'text/csv' });
		}
		if (format !== 'vcd' || !Number.isFinite(threshold) || threshold <= 0 || threshold > 5)
			throw new Error('请选择有效门限');
		lines.push('$timescale 1ps $end', '$scope module LA1 $end', `$comment threshold ${threshold} V $end`);
		for (const c of channels)
			lines.push(`$var wire 1 ${String.fromCharCode(32 + slot(c))} ${c.channel} $end`);
		lines.push('$upscope $end', '$enddefinitions $end');
		const prev: string[] = [];
		let stamp = -1;
		for (const row of t.rows) {
			for (const c of channels) {
				const i = slot(c);
				const v = row[i];
				const logic = v === null ? 'x' : v >= threshold ? '1' : '0';
				if (prev[i] === logic)
					continue;
				if (stamp !== row[0]) {
					stamp = row[0];
					lines.push(`#${stamp}`);
				}
				prev[i] = logic;
				lines.push(logic + String.fromCharCode(32 + i));
			}
		}
		if (stamp !== t.end)
			lines.push(`#${t.end}`);
		return new Blob([lines.join('\n'), '\n'], { type: 'text/plain' });
	}
}
