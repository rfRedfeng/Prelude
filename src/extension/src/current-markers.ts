import type { Board } from './board.ts';
import type { Simulation } from './session.ts';
import type { LawLayer } from './law-markers.ts';
import { labelSettings, wireLabels } from './wire-labels.ts';
import { animationFloorMa, type Flow } from './wire-flow.ts';

const line = 'line' as EDMT_IndicatorMarkerType;
const spacing = 16;
export const currentColors = ['#24c8e5', '#62da84', '#ffcc36', '#ff883a', '#ff4141'] as const;
export type MarkerGroups = Map<string, IDMT_IndicatorMarkerShape[]>;

const key = 'prelude.currentAnimation.v1';
let enabled: boolean | undefined;

export function currentEnabled() {
	if (enabled === undefined) {
		try { enabled = eda.sys_Storage?.getExtensionUserConfig(key) !== false; }
		catch { enabled = true; }
	}
	return enabled;
}

export async function toggleCurrent() {
	enabled = !currentEnabled();
	let saved = false;
	try {
		const storage = eda.sys_Storage;
		saved = !!await storage?.setExtensionUserConfig(key, enabled) && storage.getExtensionUserConfig(key) === enabled;
	}
	catch { /* Keep the setting for this session. */ }
	eda.sys_Message.showToastMessage('导线电流动画已' + (enabled ? '开启' : '关闭') + (saved ? '' : '（本次会话）'), undefined, 3);
}

export class CurrentMarkers {
	private phases = new Map<number, number>();
	private wall?: number;
	private clock?: number;

	read(_board: Board, sim: Simulation, wall = Date.now(), layer?: LawLayer) {
		const clock = sim.cpu.cycles();
		const elapsed = this.wall !== undefined && this.clock !== clock
			? Math.min(100, Math.max(0, wall - this.wall)) / 1000 : 0;
		this.wall = wall;
		this.clock = clock;
		const bands = new Map<number, IDMT_IndicatorMarkerShape[]>();
		const key: number[] = [];
		let count = 0;
		const draw = ({ id, a, b, offset, ma, alarm }: Flow) => {
			const length = Math.hypot(b.x - a.x, b.y - a.y);
			if (!length || !Number.isFinite(ma)) return;
			const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
			const current = Math.abs(ma);
			const band = alarm ? 4 : current < 0.5 ? 0 : current < 3 ? 1 : current < 15 ? 2 : 3;
			const marks = bands.get(band) ?? [];
			bands.set(band, marks);
			if (alarm) {
				key.push(id, band);
				const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
				marks.push({ type: line, startX: a.x, startY: a.y, endX: b.x, endY: b.y });
				for (const sign of [-1, 1]) marks.push({ type: line, startX: x - 3, startY: y - sign * 3, endX: x + 3, endY: y + sign * 3 });
				count += 3;
				return;
			}
			// Saturate below half a pitch per paint to avoid apparent reversal.
			const speed = 7 + 67 * current / (current + 3);
			const phase = ((this.phases.get(id) ?? 0) + Math.sign(ma) * elapsed * speed + spacing) % spacing;
			this.phases.set(id, phase);
			key.push(id, band, Math.round(phase * 10));
			for (let at = (offset + phase) % spacing - spacing; at < length && count < 4096; at += spacing) {
				const from = Math.max(0, at - 1.6), to = Math.min(length, at + 1.6);
				if (to <= from) continue;
				marks.push({ type: line, startX: a.x + dx * from, startY: a.y + dy * from, endX: a.x + dx * to, endY: a.y + dy * to });
				count++;
			}
		};
		const animate = currentEnabled();
		const options = labelSettings();
		const flows = sim.visuals?.flows(options.current) ?? [];
		for (const flow of flows) if (flow.alarm || (animate && Math.abs(flow.ma)>=animationFloorMa && !layer?.nets.has(flow.net))) draw(flow);
		// Keep the overlay below fault markers and above the sheet. Instantaneous
		// KCL arrows take precedence over averaged particles on selected nets.
		const groups: MarkerGroups = new Map(layer?.groups);
		const labels = wireLabels(sim, flows, groups, options, layer);
		for (const [band, color] of currentColors.entries()) {
			const marks = bands.get(band);
			if (marks?.length) groups.set(color, marks);
		}
		return { groups, key: JSON.stringify(key) + labels + (layer?.key ?? '') };
	}
}
