import type { Board, Part, Wire } from './board.ts';
import { canonicalNet } from '../../core/circuit/topology.ts';
import { ledBrightness } from '../../sensor-sdk/components.mjs';
import { originalParts } from './board.ts';
import { deviceModel } from './registry.ts';

export interface Device {
	model: 'LED' | 'SW' | 'R' | 'V' | 'G';
	uid: string;
	ref: string;
	x: number;
	y: number;
	rotation: number;
	value?: string;
	anchors: number[][];
}

function component(p: Part, wires: Wire[]): Device {
	const pins = [...p.pins].sort((a, b) => Number(a.number) - Number(b.number));
	const [a, b, c, d] = pins;
	const { uid, ref, x, y } = p;
	if (p.model === 'SW') {
		// The 4-pad switch has two equipotential pairs. Terminate the two
		// traces on the actual left/right pins of the 54-unit SPST.
		if (a.y !== b.y || c.y !== d.y || a.x !== c.x || b.x !== d.x || a.y <= c.y || b.x <= a.x)
			throw new Error(`${ref} 暂需水平两排触点，1、2 脚在上方`);
		for (const [first, last, side] of [[a, b, 1], [c, d, -1]] as const) {
			let attached = 0;
			for (const w of wires) {
				const line = w.line.flat();
				const next = [];
				for (let i = 0; i < line.length; i += 4) {
					let [u, v, h, k] = line.slice(i, i + 4);
					if (v === first.y && k === v && Math.min(u, h) === first.x && Math.max(u, h) === last.x)
						continue;
					if (v === first.y && [first.x, last.x].includes(u))
						[u, v, h, k] = [h, k, u, v];
					if (k === first.y && [first.x, last.x].includes(h)) {
						if (v !== k || (u - x) * side <= 27)
							throw new Error(`${ref} 触点引线空间不足或方向不支持`);
						h = x + side * 27;
						next.push(h, k, h, y);
						attached++;
					}
					next.push(u, v, h, k);
				}
				w.line = next;
			}
			if (attached !== 1)
				throw new Error(`${ref} 每组触点需一条外接引线`);
		}
		return { uid, ref, x, y, rotation: 0, model: 'SW', anchors: [[x - 27, y], [x + 27, y]] };
	}
	const led = p.model === 'LED';
	// System LED pin 1 is A, the supported physical LED pin 1 is K.
	const [left, right] = led ? [b, a] : [a, b];
	const rotation = left.y === y ? (left.x < x ? 0 : 180) : (left.y > y ? 90 : 270);
	return { uid, ref, x, y, rotation, model: led ? 'LED' : 'R', value: led ? undefined : `${p.ohms}Ω`, anchors: [[left.x, left.y], [right.x, right.y]] };
}

function supplyDevice(ref: string, ground: boolean, x: number, y: number, direction: number): Device {
	const anchors = [[x, y]];
	// Ground pin 1 is at the origin. Source rotations read back counterclockwise,
	// whereas the placement API takes clockwise angles (Y grows upwards).
	if (ground)
		return { uid: `@${ref}`, model: 'G', ref, x, y, rotation: (360 - direction) % 360, anchors };
	// Rail pin 1 is ten units right of the origin at 0°, unlike a power flag.
	const rotation = (450 - direction) % 360;
	const dx = direction === 90 ? -10 : direction === 270 ? 10 : 0;
	const dy = direction === 0 ? 10 : direction === 180 ? -10 : 0;
	return { uid: `@${ref}`, model: 'V', ref, x: x + dx, y: y + dy, rotation, anchors, value: '3.3V' };
}

export function plan(board: Board) {
	const wires = board.wires.map(w => ({ ...w, line: w.line.flat() }));
	const devices = [...board.leds, ...board.switches, ...board.resistors].map(p => component(p, wires));
	const originals = originalParts(board);
	for (const w of wires) {
		const ground = w.net === 'GND';
		if (!ground && canonicalNet(w.net) !== '3V3')
			continue;
		const ref = (ground ? 'GND' : 'V') + (devices.length + 1);
		const line = w.line;
		const terminals: number[][] = [];
		for (let i = 0; i < line.length; i += 2)
			terminals.push([line[i], line[i + 1]]);
		if (w.supply) {
			const { x, y, rotation } = w.supply;
			if (!terminals.some(([a, b]) => a === x && b === y))
				throw new Error(`${w.net} 电源符号锚点在调整接线后已丢失`);
			devices.push(supplyDevice(ref, ground, x, y, rotation));
			continue;
		}
		const free = terminals.filter(([x, y]) => terminals.filter(([a, b]) => a === x && b === y).length === 1
			&& !devices.some(d => d.anchors.some(([a, b]) => a === x && b === y)) && !originals.some(c => c.pins.some(p => p.x === x && p.y === y)));
		if (free.length !== 1)
			throw new Error(`${w.net} 需要独立电源端点`);
		const [x, y] = free[0];
		devices.push(supplyDevice(ref, ground, x, y, ground ? 0 : x > board.mcu.x ? 270 : 90));
	}
	return { devices, wires };
}

interface PlacedSupply {
	uid: string;
	ref: string;
	model: string;
	x: number;
	y: number;
}

// A generated rail's number is positional in the host's wire enumeration,
// while its actual role is fixed by its physical anchor and supply model.
export function savedSupplies(devices: Device[], placed: PlacedSupply[]) {
	const supplies = devices.filter(device => device.model === 'V' || device.model === 'G');
	if (supplies.length !== placed.length)
		return devices;
	const matched = new Map<Device, PlacedSupply>();
	for (const device of supplies) {
		const candidates = placed.filter(p => p.x === device.x && p.y === device.y
			&& p.model === (device.model === 'V' ? 'Rail' : 'Ground'));
		if (candidates.length !== 1)
			return devices;
		matched.set(device, candidates[0]);
	}
	if (new Set(matched.values()).size !== supplies.length)
		return devices;
	return devices.map((device) => {
		const match = matched.get(device);
		return match ? { ...device, ref: match.ref, uid: match.uid } : device;
	});
}

// Use the attached display driver for both native rendering and measurements.
// Older callers without a bound part use the SDK's standard LED response.
const displays = new WeakMap<Part, ReturnType<typeof deviceModel>>();
export function intensity(ma: number, part?: Part) {
	if (!Number.isFinite(ma) || ma < 0)
		throw new Error('无效的 LED 电流');
	if (!part?.profile)
		return ledBrightness(ma);
	let display = displays.get(part);
	if (!display) {
		display = deviceModel(part.profile, part.nets);
		displays.set(part, display);
	}
	const { brightness } = display.transact({ currentMA: ma });
	if (!Number.isInteger(brightness) || brightness < 0 || brightness > 255)
		throw new Error(`${part.ref} 的模型未提供有效亮度`);
	return brightness;
}

// The 4.1.128 exporter enumerates parts in editor order. Always take fresh
// instance IDs from SESSION_START, including after a save/reopen.
export function channels(xml: string, order: string[]) {
	const ids = Array.from(xml.matchAll(/<item\s[^>]*itemtype="Led"[^>]*CircId="(Led-\d+)"/g), m => m[1]);
	if (!order.length || ids.length !== order.length || new Set(ids).size !== ids.length || new Set(order).size !== order.length)
		throw new Error('仿真网表与灯体不一致');
	return new Map(order.map((uid, i) => [uid, ids[i]]));
}
