import type { Board, Component, Wire } from './board.ts';
import type { Device } from './devices.ts';
import { convert, originalParts } from './board.ts';
import { solve } from './circuit.ts';
import { definition } from './registry.ts';

export interface Observed {
	uid: string;
	id: string;
	ref: string;
	device?: string;
	symbol?: string;
	model?: string;
	value?: string;
	voltage?: string;
	pins: [string, string, number, number][];
}

// A wire crossing is not a junction. Only segments sharing endpoints or a
// T junction in the same editor wire form a route. Net names alone never
// manufacture an I2C connection. Power is assigned by the actual rail bodies.
function topology(wires: Wire[], observed: Observed[], devices: Device[]) {
	const endpoints = new Map<string, number>();
	const powers = new Map<number, string>();
	const key = (x: number, y: number) => `${x},${y}`;
	for (const [i, wire] of wires.entries()) {
		const points = wire.line.flat();
		const segments = Array.from({ length: points.length / 4 }, (_, j) => points.slice(j * 4, j * 4 + 4));
		const touches = ([x, y]: number[], [a, b, c, d]: number[]) =>
			x >= Math.min(a, c) && x <= Math.max(a, c) && y >= Math.min(b, d) && y <= Math.max(b, d);
		const group = new Set([segments[0]]);
		for (const seg of group) {
			for (const other of segments) {
				if (touches(seg, other) || touches(seg.slice(2), other) || touches(other, seg) || touches(other.slice(2), seg))
					group.add(other);
			}
		}
		if (!points.length || points.length % 4 || group.size !== segments.length)
			throw new Error('原理图存在断开的线段');
		for (let j = 0; j < points.length; j += 2) {
			const at = key(points[j], points[j + 1]);
			if (endpoints.has(at) && endpoints.get(at) !== i)
				throw new Error(`原理图多个网络共用端点 ${at}`);
			endpoints.set(at, i);
		}
	}
	for (const d of devices.filter(d => d.model === 'V' || d.model === 'G')) {
		const actual = observed.find(p => p.uid === d.uid);
		if (!actual || actual.model !== (d.model === 'V' ? 'Rail' : 'Ground') || (d.model === 'V' && actual.voltage !== d.value))
			throw new Error(`${d.ref} 电源模型或电压不符`);
		const [, , x, y] = actual.pins[0];
		const n = endpoints.get(key(x, y));
		if (n === undefined || powers.has(n))
			throw new Error(`${d.ref} 电源断开或重复`);
		powers.set(n, d.model === 'V' ? '3V3' : 'GND');
	}
	return (x: number, y: number) => {
		const n = endpoints.get(key(x, y));
		return n === undefined ? '' : powers.get(n) ?? `wire-${n}`;
	};
}

export function coordinate(source: Board, devices: Device[], observed: Observed[], wires: Wire[]) {
	if (new Set(observed.map(p => p.uid)).size !== observed.length || observed.length !== devices.length + originalParts(source).length)
		throw new Error('原理图器件集合不完整');
	const netAt = topology(wires, observed, devices);
	for (const p of source.omitted ?? []) {
		const actual = observed.find(q => q.uid === p.uid);
		if (!actual || actual.model !== 'PRV' || p.ref !== actual.ref || p.props.Device !== actual.device || p.props.Symbol !== actual.symbol
			|| actual.pins.length !== p.pins.length || p.pins.some(a => !actual.pins.some(([n,,x, y]) => n === a.number && x === a.x && y === a.y))) {
			throw new Error(`${p.ref} 仅保留的图上器件已改变`);
		}
	}
	const components: Record<string, Component> = {};
	const expected = new Map<string, string>();
	const reverse = new Map<string, string>();
	const symbols = source.parts.map((p) => {
		const actual = observed.find(item => item.uid === p.uid);
		if (!actual || actual.ref !== p.ref)
			throw new Error(`${p.ref} 未找到仿真实例`);
		const def = definition(p.profile);
		const original = originalParts(source).includes(p);
		if (original && (p.props.Device !== actual.device || p.props.Symbol !== actual.symbol || actual.model !== 'PRV'))
			throw new Error(`${p.ref} 原理图原器件身份不一致`);
		const props = { ...p.props };
		if (['capacitor', 'inductor'].includes(def.category) && actual.value !== p.props.Value)
			throw new Error(`${p.ref} 容量与源图不一致`);
		if (def.category === 'resistor') {
			if (actual.model !== 'Resistor' || !actual.value)
				throw new Error(`${p.ref} 仿真电阻无效`);
			props.Value = actual.value;
		}
		const pinInfoMap: Component['pinInfoMap'] = {};
		const pins = def.pins.filter(({ number }) => !p.physical || p.physical[number]).map(({ number, label }) => {
			const targetNumber = def.category === 'led'
				? (number === '1' ? '2' : '1')
				: def.category === 'switch' ? (Number(number) <= 2 ? '2' : '1') : number;
			const real = original && p.physical ? p.physical[number] : targetNumber;
			const pin = actual.pins.find(q => q[0] === real);
			const anchor = p.pins.find(q => q.number === number);
			if (!pin || (original && (p.physical
				? !anchor || anchor.x !== pin[2] || anchor.y !== pin[3]
				: label !== pin[1]))) {
				throw new Error(`${p.ref} 仿真引脚不符 ${number}`);
			}
			const [, , x, y] = pin;
			const net = netAt(x, y);
			const src = p.nets[Number(number)];
			const canonical = ['3V3', '+3V3', '+3.3V', '3.3V'].includes(src) ? '3V3' : src;
			if (src.startsWith('\0') !== !net || (net && (
				(expected.has(canonical) && expected.get(canonical) !== net)
				|| (reverse.has(net) && reverse.get(net) !== canonical)
				|| (['GND', '3V3'].includes(canonical) && net !== canonical)
				|| (['GND', '3V3'].includes(net) && net !== canonical)
			))) {
				throw new Error(`${p.ref}.${number} 仿真链路与源图不一致`);
			}
			if (net) {
				expected.set(canonical, net);
				reverse.set(net, canonical);
			}
			pinInfoMap[number] = { number, name: label, net };
			return { number, x, y };
		});
		components[p.uid] = { props, pinInfoMap };
		return { ...p, id: actual.id, pins };
	});
	const profiles = Object.fromEntries(source.parts.filter(p => p.physical).map(p => [p.uid, p.profile]));
	const target = convert(symbols, components, wires, profiles);
	target.omitted = source.omitted;
	for (const warning of source.warnings) {
		if (!target.warnings.includes(warning))
			target.warnings.push(warning);
	}
	target.pinSimulation = source.pinSimulation;
	target.portSimulation = source.portSimulation;
	for (const r of target.resistors) {
		if (r.ohms !== source.resistors.find(s => s.uid === r.uid)?.ohms)
			throw new Error(`${r.ref} 阻值与源图不符`);
	}
	const config = (board: Board) => solve(board, new Set(), 0, 0).wiring;
	if (JSON.stringify(config(source)) !== JSON.stringify(config(target)))
		throw new Error('总线端口与源图不符');
	return target;
}
