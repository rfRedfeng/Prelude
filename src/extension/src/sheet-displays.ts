import type { MarkerGroups } from './current-markers.ts';
import type { DisplayFrame } from '../../core/contracts/index.ts';
import type { DisplayPlacement } from './display-layout.ts';
import { displayMarkers } from './display-markers.ts';

type Canvas = Pick<DMT_EditorControl, 'generateIndicatorMarkers' | 'removeIndicatorMarkers'>;

// Pro owns a single temporary marker layer per tab. The controller serializes
// updates with STOP. Merge all modules before each submission, never use the
// implicit focused document and never write simulation samples into the sheet.
export class SheetDisplays {
	private painted = false;
	private pending?: Promise<void>;
	private disabled = false;
	private last = '';
	private next = 0;
	private runId?: string;
	private sampleSeq = 0;
	private tab: string;
	private api: Canvas;
	private placement: ReadonlyMap<string, DisplayPlacement>;
	private warn: (message: string) => void;

	constructor(tab: string, api: Canvas, placement: ReadonlyMap<string, DisplayPlacement>, warn: (message: string) => void) {
		this.tab = tab;
		this.api = api;
		this.placement = placement;
		this.warn = warn;
	}

	bindRun(runId: string) {
		this.runId = runId;
		this.sampleSeq = 0;
		this.last = '';
	}

	private unavailable(reason: string) {
		this.disabled = true;
		this.warn(reason + '，可双击显示屏查看画面');
	}

	async refresh(
		read: () => DisplayFrame[],
		force = false,
		runId?: string,
		sampleSeq?: number,
		extra?: () => { key: string; marks: IDMT_IndicatorMarkerShape[]; groups?: MarkerGroups },
	) {
		if (runId !== undefined && this.runId !== undefined && runId !== this.runId)
			return;
		if (sampleSeq !== undefined && sampleSeq < this.sampleSeq)
			return;
		if (this.disabled || this.pending || (!force && Date.now() < this.next))
			return;
		this.next = Date.now() + 80;
		try {
			this.pending = this.draw(read(), sampleSeq, extra?.());
			await this.pending;
		}
		catch (error) {
			this.unavailable('仿真显示屏更新失败' + (error instanceof Error ? ' · ' + error.message : ''));
		}
		finally {
			this.pending = undefined;
		}
	}

	private async draw(
		frames: DisplayFrame[],
		sampleSeq?: number,
		extra?: { key: string; marks: IDMT_IndicatorMarkerShape[]; groups?: MarkerGroups },
	) {
		const extraMarks = extra?.marks ?? [];
		// A missing screen location must not hide unrelated wires and LEDs.
		if (extra) frames = frames.filter(d => this.placement.has(d.uid));
		if (!frames.length && !extraMarks.length && !extra?.groups?.size) {
			if (this.painted) {
				if (!await this.remove())
					return this.unavailable('无法清除上一帧临时标记');
				this.last = '';
			}
			if (sampleSeq !== undefined)
				this.sampleSeq = sampleSeq;
			return;
		}
		// A missing marker layer is normal on some simulation tabs. Rendering
		// in an explicitly opened device inspector is independent of this layer.
		if (!this.tab || !this.api?.generateIndicatorMarkers || !this.api?.removeIndicatorMarkers
			|| (frames.length > 0 && frames.some(d => !this.placement.has(d.uid)))) {
			this.disabled = true;
			return;
		}
		const key = JSON.stringify([frames.map(d => [d.uid, d.on, d.pixels]), extra?.key ?? '']);
		if (this.last === key) return;
		if (this.painted && !await this.remove())
			return this.unavailable('无法清除上一帧临时标记');
		if (this.disabled) return;
		const marks = frames.flatMap(d => displayMarkers(d, this.placement.get(d.uid)!)).concat(extraMarks);
		const color = { r: 24, g: 181, b: 206, alpha: 1 };
		const batches = marks.length ? [{ marks, color, width: 0.92 }] : [];
		for (const [hex, group] of extra?.groups ?? []) {
			const rgb = parseInt(hex.slice(1), 16);
			batches.push({ marks: group, color: { r: rgb >> 16, g: rgb >> 8 & 255, b: rgb & 255, alpha: 1 }, width: 2.2 });
		}
		try {
			for (const b of batches) {
				if (this.disabled) return;
				if (!await this.api.generateIndicatorMarkers(b.marks, b.color, b.width, false, this.tab)) {
					if (this.painted) await this.remove();
					this.disabled = true;
					return;
				}
				this.painted = true;
			}
		}
		catch (error) {
			if (this.painted) await this.remove().catch(() => false);
			throw error;
		}
		if (this.painted) {
			this.last = key;
			if (sampleSeq !== undefined)
				this.sampleSeq = sampleSeq;
		}
		else {
			this.disabled = true;
		}
	}

	private async remove() {
		if (!await this.api.removeIndicatorMarkers(this.tab)) return false;
		this.painted = false;
		return true;
	}

	async close() {
		this.disabled = true;
		// Closing a tab may dispose its session while the editor is still
		// processing the last draw. Wait before clearing that exact tab.
		await this.pending?.catch(() => {});
		if (!this.painted) return;
		try {
			if (await this.remove()) return;
		}
		catch { /* Tab may have been closed already. Never retry on another page. */ }
		this.warn('无法确认图上显示已清除，请在原理图检查临时标记');
	}
}
