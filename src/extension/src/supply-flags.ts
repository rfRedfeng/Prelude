import type { Wire } from './board.ts';
import { canonicalNet } from '../../core/circuit/topology.ts';
import { routes } from './instrument-wires.ts';

interface SupplyFlag {
	x: number;
	y: number;
	net: string;
	rotation: number;
}

// Flag pins are explicit vertices. A bend or T can repeat a point within
// one wire, but the same point on two different wires is ambiguous.
export function applySupplyFlags(wires: Wire[], flags: SupplyFlag[]): Wire[] {
	if (!flags.length)
		return wires;
	const result = wires.map(w => ({ ...w }));
	const vertices = new Map<string, Set<Wire>>();
	for (const wire of result) {
		for (const [x, y, u, v] of routes(wire)) {
			for (const point of [`${x},${y}`, `${u},${v}`]) {
				const at = vertices.get(point) ?? new Set<Wire>();
				at.add(wire);
				vertices.set(point, at);
			}
		}
	}
	for (const { x, y, net, rotation } of flags) {
		const power = canonicalNet(net);
		if (power !== '3V3' && power !== 'GND')
			throw new Error(`不支持的电源网络 ${net || '（空）'}，仅支持 3V3 和 GND`);
		if (!Number.isFinite(x) || !Number.isFinite(y) || ![0, 90, 180, 270].includes(rotation))
			throw new Error(`${net} 电源符号的锚点或方向无效`);
		const at = vertices.get(`${x},${y}`);
		if (at?.size !== 1)
			throw new Error(`${net} 电源符号 (${x}, ${y}) 需要唯一的导线端点或拐点`);
		const [wire] = at;
		if (wire.net && canonicalNet(wire.net) !== power)
			throw new Error(`${net} 电源符号与导线网络 ${wire.net} 冲突`);
		if (wire.supply)
			throw new Error(`${net} 同一导线上的电源符号重复`);
		wire.net ||= net;
		wire.supply = { x, y, rotation };
	}
	return result;
}
