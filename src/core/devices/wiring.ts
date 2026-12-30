import type { RuntimeCircuit as Board, RuntimePart as Part } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';

export interface Wiring {
	pins: { SDA: number; SCL: number };
	addr: number;
	endpoints?: Record<'SDA' | 'SCL', { uid: string; io: number }[]>;
}

type Lookup = (id: string) => Definition;
type Root = (net: string) => string;

export function terminal(part: Part, role: string, definition: Lookup) {
	const pin = definition(part.profile).pins.find(p => p.role === role);
	const net = pin && part.nets[Number(pin.number)];
	if (!net)
		throw new Error(`${part.ref} 缺少模型端口 ${role}`);
	return net;
}

// Candidate paths are for diagnostics only. No branch in this graph is
// replaced by a short in the transient solver. A switch can open at runtime.
function paths(board: Board, root: Root, high: string, low: string) {
	const links = new Map<string, Set<string>>();
	const pulls = new Set<string>();
	for (const p of [...board.resistors, ...board.switches]) {
		const contact = p.model === 'SW';
		const a = root(p.nets[1]);
		const b = root(p.nets[contact ? 3 : 2]);
		if (a === b || a === low || b === low)
			continue;
		if (a === high || b === high) {
			if (p.ohms)
				pulls.add(a === high ? b : a);
			continue;
		}
		if (!board.pinSimulation)
			continue;
		if (!links.has(a))
			links.set(a, new Set());
		if (!links.has(b))
			links.set(b, new Set());
		links.get(a)!.add(b);
		links.get(b)!.add(a);
	}
	return (target: string) => {
		const nodes = new Set([target]);
		for (const node of nodes) {
			for (const other of links.get(node) ?? [])
				nodes.add(other);
		}
		const pins = board.controllers.flatMap(({ part, gpio }) =>
			[...gpio].filter(([, net]) => nodes.has(root(net))).map(([io]) => ({ uid: part.uid, io })));
		return { pins, pull: [...nodes].some(n => pulls.has(n)) };
	};
}

// Verify static power, strapping and supported auxiliary pins. In pin-level
// mode missing pull-ups, split or shared buses and address collisions remain
// in the circuit, so firmware and instruments can observe the actual fault.
export function sensorWiring(board: Board, root: Root, high: string, low: string, definition: Lookup) {
	if (!board.pinSimulation && board.sensors.length > 1)
		throw new Error('多个传感器需要逐位电气内核');
	return i2cWiring(board, board.sensors, root, high, low, definition,
		(sensor, port) => sht31Address(sensor, port, high, low, definition));
}

export function sht31Address(sensor: Part, port: (role: string) => string, high: string, low: string, definition: Lookup) {
	const profile = definition(sensor.profile);
	if (port('VDD') !== high || port('GND') !== low || ![high, low].includes(port('ADDR')) || profile.bus.address !== 0x44)
		throw new Error(`${sensor.ref} 请核对 VDD、VSS 与 ADDR，ADDR 需接 GND 或 3V3`);
	for (const name of ['ALERT', 'NRESET', 'R', 'EPAD']) {
		if (!port(name).startsWith('\0') && !(name === 'EPAD' && port(name) === low))
			throw new Error(`${sensor.ref} 尚未建模 ${name} 的接线`);
	}
	return port('ADDR') === high ? 0x45 : profile.bus.address;
}

// Component packages validate their supply/straps. The assembler shares the
// same diagnostics for bus lines, without replacing any actual circuit nodes.
export function i2cWiring(
	board: Board, parts: Part[], root: Root, high: string, low: string, definition: Lookup,
	address: (part: Part, port: (role: string) => string) => number,
) {
	const warnings: string[] = [];
	const devices = new Map<string, Wiring>();
	if (!parts.length)
		return { devices, warnings };
	const resolve = paths(board, root, high, low);
	const occupied = new Map<string, string>();
	for (const part of parts) {
		const port = (role: string) => root(terminal(part, role, definition));
		const addr = address(part, port);
		const warn = (message: string) => {
			if (!board.pinSimulation)
				throw new Error(message);
			warnings.push(message);
		};
		const line = (role: string) => {
			const target = port(role);
			const { pins, pull } = resolve(target);
			if (target === high || target === low)
				warn(`${part.ref} ${role} 直连电源或地`);
			if (!pins.length || (!board.pinSimulation && pins.length !== 1))
				warn(`${part.ref} ${role} 需连接唯一 GPIO，未找到有效路径`);
			if (!pull)
				warn(`${part.ref} ${role} 缺少外部上拉电阻`);
			return pins;
		};
		const endpoints = { SDA: line('SDA'), SCL: line('SCL') };
		if (port('SDA') === port('SCL'))
			warn(`${part.ref} SDA 和 SCL 短接`);
		const key = JSON.stringify([port('SDA'), port('SCL'), addr]);
		if (occupied.has(key))
			warn(`${part.ref} 和 ${occupied.get(key)} 在同一总线使用地址 0x${addr.toString(16)}，会同时响应`);
		occupied.set(key, part.ref);
		const io = (pins: typeof endpoints.SDA) => pins.length === 1 ? pins[0].io : -1;
		const pins = { SDA: io(endpoints.SDA), SCL: io(endpoints.SCL) };
		const unambiguous = board.controllers.length === 1 && pins.SDA !== -1 && pins.SCL !== -1;
		devices.set(part.uid, unambiguous ? { pins, addr } : { pins, addr, endpoints });
	}
	return { devices, warnings };
}
