import type { DisplayFrame } from '../../core/contracts/index.ts';
import type { Board } from './board.ts';
import type { DisplayPlacement } from './display-layout.ts';
import type { Simulation } from './session.ts';
import { intensity } from './devices.ts';

const line = 'line' as EDMT_IndicatorMarkerType;
const rectangle = 'rectangle' as EDMT_IndicatorMarkerType;

// Non-destructive temporary line markers for real solved LED brightness and
// switch contact state. Uses line shapes only so display frame checks stay exact.
export function componentMarkers(board: Board, sim?: Simulation, options?: { leds?: boolean; switches?: boolean }): { key: string; marks: IDMT_IndicatorMarkerShape[] } {
	const showLeds = options?.leds !== false;
	const showSwitches = options?.switches !== false;
	const marks: IDMT_IndicatorMarkerShape[] = [];
	const state: (string | number | boolean)[] = [];
	if (showLeds) {
		for (const led of board.leds) {
			const ma = sim?.state.currents.get(led.uid) ?? 0;
			const brightness = ma > 0 ? intensity(ma, led) : 0;
			state.push(led.uid, brightness);
			if (brightness <= 0 || !Number.isFinite(led.x) || !Number.isFinite(led.y))
				continue;
			const inner = 8;
			const outer = 12 + Math.round((brightness / 255) * 6);
			for (let i = 0; i < 8; i++) {
				const angle = (i * Math.PI) / 4;
				const cx = Math.cos(angle);
				const cy = Math.sin(angle);
				marks.push({
					type: line,
					startX: led.x + cx * inner,
					startY: led.y + cy * inner,
					endX: led.x + cx * outer,
					endY: led.y + cy * outer,
				});
			}
		}
	}
	if (showSwitches) {
		for (const sw of board.switches) {
			const closed = Boolean(sim?.closed.has(sw.uid));
			state.push(sw.uid, closed);
			if (!closed || !Number.isFinite(sw.x) || !Number.isFinite(sw.y))
				continue;
			const leftPin = sw.pins.find(p => Number(p.number) === 1) ?? sw.pins[0];
			const rightPin = sw.pins.find(p => Number(p.number) === 3) ?? sw.pins[1];
			const x1 = leftPin && Number.isFinite(leftPin.x) ? leftPin.x : sw.x - 10;
			const y1 = leftPin && Number.isFinite(leftPin.y) ? leftPin.y : sw.y;
			const x2 = rightPin && Number.isFinite(rightPin.x) ? rightPin.x : sw.x + 10;
			const y2 = rightPin && Number.isFinite(rightPin.y) ? rightPin.y : sw.y;
			marks.push({ type: line, startX: x1, startY: y1, endX: x2, endY: y2 });
		}
	}
	return { key: JSON.stringify(state), marks };
}

// The display axes are measured from the symbol pins in the current drawing.
// One horizontal run becomes one stroke. In particular, an isolated pixel is
// a short line, not a host-specific point marker with crosshairs.
export function displayMarkers(frame: DisplayFrame, p: DisplayPlacement): IDMT_IndicatorMarkerShape[] {
	const { width, height, pixels } = frame;
	const point = (x: number, y: number) => ({
		x: p.x + x * p.xx + y * p.yx,
		y: p.y + x * p.xy + y * p.yy,
	});
	const hw = width / 2 + 2;
	const hh = height / 2 + 2;
	const a = point(-hw, -hh);
	const b = point(hw, hh);
	const markers: IDMT_IndicatorMarkerShape[] = [{
		type: rectangle, left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
		top: Math.max(a.y, b.y), bottom: Math.min(a.y, b.y),
	}];
	if (p.anchor) {
		// Unframed headers have a separate, upright screen next to the part.
		const { x, y } = p.anchor;
		const dx = x - p.x, dy = y - p.y;
		const scale = Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
		if (scale > 1) {
			markers.push({ type: line, startX: x, startY: y, endX: p.x + dx / scale, endY: p.y + dy / scale });
		}
	}
	if (!frame.on) return markers;
	const stride = Math.ceil(width / 8);
	for (let y = 0; y < height; y++) {
		let first = -1;
		for (let x = 0; x <= width; x++) {
			if (x < width && (pixels[y * stride + (x >> 3)] & (128 >> (x & 7)))) {
				if (first < 0) first = x;
			}
			else if (first >= 0) {
				const row = y + 0.5 - height / 2;
				const start = point(first + 0.25 - width / 2, row);
				const end = point(x - 0.25 - width / 2, row);
				markers.push({ type: line, startX: start.x, startY: start.y, endX: end.x, endY: end.y });
				first = -1;
			}
		}
	}
	return markers;
}
