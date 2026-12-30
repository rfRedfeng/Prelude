import type { DisplayFrame } from '../../core/contracts/index.ts';
import type { DisplayPlacement } from './display-layout.ts';
import { displayMarkers } from './display-markers.ts';

interface ScreenWindow {
	readonly closed: boolean;
	update: (frames: DisplayFrame[]) => Promise<void>;
	close: () => Promise<void>;
}

type Canvas = Pick<DMT_EditorControl, 'generateIndicatorMarkers' | 'removeIndicatorMarkers'>;

// Pro owns a single temporary marker layer per tab. The controller serializes
// updates with STOP. Merge all modules before each submission, never use the
// implicit focused document and never write simulation samples into the sheet.
export class SheetDisplays {
	private painted = false;
	private floating = false;
	private fallback?: ScreenWindow;
	private pending?: Promise<void>;
	private disabled = false;
	private last = '';
	private next = 0;
	private tab: string;
	private api: Canvas;
	private placement: ReadonlyMap<string, DisplayPlacement>;
	private warn: (message: string) => void;

	constructor(tab: string, api: Canvas, placement: ReadonlyMap<string, DisplayPlacement>, warn: (message: string) => void, fallback?: ScreenWindow) {
		this.tab = tab;
		this.fallback = fallback;
		this.api = api;
		this.placement = placement;
		this.warn = warn;
	}

	private unavailable(reason: string) {
		this.disabled = true;
		this.warn(reason + '，可双击显示屏查看画面');
	}

	async refresh(read: () => DisplayFrame[], force = false) {
		if (this.disabled || this.pending || this.fallback?.closed || (!force && Date.now() < this.next))
			return;
		this.next = Date.now() + 80;
		try {
			this.pending = this.draw(read());
			await this.pending;
		}
		catch {
			this.unavailable('仿真显示屏更新失败');
		}
		finally {
			this.pending = undefined;
		}
	}

	private async draw(frames: DisplayFrame[]) {
		if (!frames.length) return;
		// The floating view also reports backlight and first-write state.
		const key = () => JSON.stringify(frames.map(d => this.floating
			? [d.uid, d.on, d.backlight, !!d.writes, d.pixels]
			: [d.uid, d.on, d.pixels]));
		const before = key();
		if (this.last === before) return;
		const wasFloating = this.floating;
		if (!this.floating) {
			// Never guess a tab from its title or draw on the focused document.
			// Some SimulIDE canvases also reject markers with a valid tab ID.
			try {
				this.floating = !await this.paint(frames);
			}
			catch {
				this.floating = true;
			}
		}
		if (this.disabled) return;
		if (this.floating) {
			if (!this.fallback) return this.unavailable('当前仿真页无法使用临时标记');
			await this.fallback.update(frames);
		}
		this.last = wasFloating === this.floating ? before : key();
	}

	private async paint(frames: DisplayFrame[]) {
		if (!this.tab || !this.api?.generateIndicatorMarkers || !this.api?.removeIndicatorMarkers
			|| frames.some(d => !this.placement.has(d.uid)))
			return false;
		if (this.painted && !await this.remove()) return false;
		if (this.disabled) return false;
		const marks = frames.flatMap(d => displayMarkers(d, this.placement.get(d.uid)!));
		const color = { r: 24, g: 181, b: 206, alpha: 1 };
		this.painted = await this.api.generateIndicatorMarkers(marks, color, 0.92, false, this.tab);
		return this.painted;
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
		if (this.floating) {
			try {
				await this.fallback?.close();
			}
			catch {
				this.warn('请手动关闭仿真显示屏');
			}
		}
		if (!this.painted) return;
		try {
			if (await this.remove()) return;
		}
		catch { /* Tab may have been closed already. Never retry on another page. */ }
		this.warn('无法确认图上显示已清除，请在原仿真页检查临时标记');
	}
}
