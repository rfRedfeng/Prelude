import type { Board, Part, Point } from './board.ts';
import { lcd, oled } from '../../core/devices/displays.ts';

export interface DisplayPlacement extends Point {
	xx: number;
	xy: number;
	yx: number;
	yy: number;
	/** Only for a detached readout next to a symbol or connector. */
	anchor?: Point;
}

// Full-size symbols have one drawing unit per dot. Compact symbols have
// only a screen pictogram and use the same full-resolution readout as headers.
export const displayGeometry = new Map([
	[oled.id, { model: oled, width: 128, height: 64, halfWidth: 100, halfHeight: 50, color: '#65ceeb', icon: { width: 36, height: 16 } }],
	[lcd.id, { model: lcd, width: 96, height: 18, halfWidth: 80, halfHeight: 30, color: '#afd073', icon: { width: 36, height: 8 } }],
]);
type Geometry = NonNullable<ReturnType<typeof displayGeometry.get>>;
export const glassY = -10;
export const pinPitch = 20;
export const pinLength = 20;
export const legacyDisplaySize = { halfWidth: 55, halfHeight: 35 };
export const compactDisplaySize = { halfWidth: 50, halfHeight: 30 };

interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

function rect(x: number, y: number, w: number, h: number): Box {
	return { left: x - w, right: x + w, top: y + h, bottom: y - h };
}

function extent(points: Point[]): Box {
	const xs = points.map(p => p.x);
	const ys = points.map(p => p.y);
	return { left: Math.min(...xs), right: Math.max(...xs), top: Math.max(...ys), bottom: Math.min(...ys) };
}

function overlaps(a: Box, b: Box) {
	return a.left <= b.right && a.right >= b.left && a.bottom <= b.top && a.top >= b.bottom;
}

function finite(p: Point) {
	return Number.isFinite(p.x) && Number.isFinite(p.y);
}

// Coordinates of the verified model terminals are authoritative. Metadata
// alone cannot disambiguate the two mirror conventions in saved documents.
function mounted(part: Part, shape: Geometry, halfWidth = shape.halfWidth): DisplayPlacement | undefined {
	const pin = (role: string) => {
		const number = shape.model.pins.find(p => p.role === role)?.number;
		return part.pins.find(p => p.number === number);
	};
	const a = pin('GND'), b = pin('SCL'), c = pin('VCC'), d = pin('SDA');
	if (!a || !b || !c || !d)
		return;
	const span = 2 * (halfWidth + pinLength);
	const unit = (n: number) => Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) || 0 : NaN;
	const xx = unit((b.x - a.x) / span), xy = unit((b.y - a.y) / span);
	const yx = unit((c.x - a.x) / pinPitch), yy = unit((c.y - a.y) / pinPitch);
	// Require a complete, rigid copy of the footprint.
	if (Math.abs(xx) + Math.abs(xy) !== 1 || Math.abs(yx) + Math.abs(yy) !== 1
		|| Math.abs(xx * yy - xy * yx) !== 1
		|| unit((d.x - c.x) / span) !== xx || unit((d.y - c.y) / span) !== xy)
		return;
	return { x: (a.x + d.x) / 2, y: (a.y + d.y) / 2, xx, xy, yx, yy };
}

// Fallback for connectors and old symbols. Search a bounded neighbourhood
// only. Never move a contact, cut a wire or paint over a nearby readout.
function nearby(body: Box, shape: Geometry, occupied: Box[]) {
	const cx = (body.left + body.right) / 2, cy = (body.bottom + body.top) / 2;
	const w = shape.width / 2, h = shape.height / 2;
	const candidates = [];
	for (const gap of [18, 38, 58, 78]) {
		for (const offset of [0, -20, 20, -40, 40, -60, 60, -80, 80]) {
			for (const side of [1, -1]) {
				const x = side > 0 ? body.right : body.left;
				const y = side > 0 ? body.top : body.bottom;
				candidates.push({ x: x + side * (w + gap), y: cy + offset, anchor: { x, y: cy } });
				candidates.push({ x: cx + offset, y: y + side * (h + gap), anchor: { x: cx, y } });
			}
		}
	}
	const distance = (p: Point) => (p.x - cx) ** 2 + (p.y - cy) ** 2;
	candidates.sort((a, b) => distance(a) - distance(b));
	for (const p of candidates) {
		const area = rect(p.x, p.y, w + 10, h + 10);
		if (occupied.some(b => overlaps(area, b)))
			continue;
		occupied.push(area);
		return { ...p, xx: 1, xy: 0, yx: 0, yy: -1 };
	}
}

export function displayLayout(board: Board): Map<string, DisplayPlacement> {
	const result = new Map<string, DisplayPlacement>();
	const displays = board.parts.filter(p => p.model === 'display' && displayGeometry.has(p.profile));
	if (!displays.length)
		return result;
	const occupied: Box[] = [];
	for (const wire of board.wires) {
		const line = wire.line.flat();
		if (line.length % 4 || !line.every(Number.isFinite))
			return result;
		for (let i = 0; i < line.length; i += 4)
			occupied.push(extent([{ x: line[i], y: line[i + 1] }, { x: line[i + 2], y: line[i + 3] }]));
		if (wire.supply)
			occupied.push(rect(wire.supply.x, wire.supply.y, 12, 12));
	}
	const boxes = new Map<Part, Box>();
	for (const part of [...board.parts, ...(board.omitted ?? [])]) {
		const points = [part, ...part.pins].filter(finite);
		if (!points.length)
			continue;
		const box = extent(points);
		boxes.set(part, box);
		occupied.push(box);
	}
	const detached = [], fixed = [];
	for (const part of displays) {
		const shape = displayGeometry.get(part.profile)!;
		if (part.pins.length !== shape.model.pins.length || !part.pins.every(finite)
			|| new Set(part.pins.map(p => [p.x, p.y].join(','))).size !== part.pins.length)
			continue;
		const box = boxes.get(part)!;
		const place = mounted(part, shape);
		if (!place) {
			// Reserve the whole symbol. The first library's pin rows were
			// +5/-15 relative to the body origin, the compact pair is 0/-20.
			for (const [size, dy] of [[compactDisplaySize, glassY], [legacyDisplaySize, -5]] as const) {
				const pose = mounted(part, shape, size.halfWidth);
				if (!pose) continue;
				const h = size.halfHeight;
				const w = size.halfWidth + pinLength;
				Object.assign(box, rect(pose.x + dy * pose.yx, pose.y + dy * pose.yy, pose.xx ? w : h, pose.yy ? h : w));
				break;
			}
			detached.push({ uid: part.uid, shape, box });
			continue;
		}
		const w = (place.xx ? shape.width : shape.height) / 2;
		const h = (place.yy ? shape.height : shape.width) / 2;
		const glass = rect(place.x, place.y, w + 2, h + 2);
		fixed.push({ uid: part.uid, place, glass, box });
		// Reserve the complete symbol for fallback rectangles, even if a
		// conflicting wire prevents the mounted screen from being drawn.
		const center = { x: place.x + glassY * place.yx, y: place.y + glassY * place.yy };
		const half = shape.halfHeight;
		if (place.xx) {
			box.top = center.y + half;
			box.bottom = center.y - half;
		}
		else {
			box.left = center.x - half;
			box.right = center.x + half;
		}
	}
	for (const { uid, place, glass, box } of fixed) {
		if (!occupied.some(other => box !== other && overlaps(glass, other)))
			result.set(uid, place);
	}
	detached.sort((a, b) => b.shape.width - a.shape.width || a.uid.localeCompare(b.uid));
	for (const { uid, shape, box } of detached) {
		const place = nearby(box, shape, occupied);
		if (place)
			result.set(uid, place);
	}
	return result;
}

// A compiled board belongs to one wiring revision. Share the very same
// placement between the screen renderer and the optional wire annotations.
const placements = new WeakMap<Board, ReadonlyMap<string, DisplayPlacement>>();
export function screenPositions(board: Board) {
	let layout = placements.get(board);
	if (!layout) {
		layout = displayLayout(board);
		placements.set(board, layout);
	}
	return layout;
}

export function screenAreas(board: Board) {
	const areas: Box[] = [];
	const layout = screenPositions(board);
	for (const part of board.parts) {
		const p = layout.get(part.uid);
		const shape = displayGeometry.get(part.profile);
		if (!p || !shape) continue;
		const w = (p.xx ? shape.width : shape.height) / 2;
		const h = (p.yy ? shape.height : shape.width) / 2;
		areas.push(rect(p.x, p.y, w + 4, h + 4));
	}
	return areas;
}
