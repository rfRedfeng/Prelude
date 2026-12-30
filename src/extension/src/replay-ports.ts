import type { Board } from './board.ts';
import type { Plan } from './port-engine.ts';
import { resistance } from './board.ts';
import { attr, SimulideComponents } from './simulide-components.ts';

// Recorded native XML has no MCU identity. Only attach an output at a
// terminal mapped by the capture, and verify all candidate terminals belong
// to one electrical node. A Wire or Node is continuous, not a resistor.
function connections(tags: string[]) {
	const parent = new Map<string, string>();
	const ends = new Map<string, string>();
	const id = (pin: string) => pin.replace(/^((?:Wire|Node)-\d+)-.+$/, '$1');
	const root = (pin: string) => {
		let net = id(pin);
		while (parent.has(net)) net = parent.get(net)!;
		return net;
	};
	for (const tag of tags) {
		const a = attr(tag, 'startpinid');
		const b = attr(tag, 'endpinid');
		if (a === b || ends.has(a) || ends.has(b))
			throw new Error('求解连接端点重复');
		ends.set(a, tag);
		ends.set(b, tag);
		const from = root(a);
		const to = root(b);
		if (from !== to)
			parent.set(from, to);
	}
	return { ends, root };
}

// Pro 4.1.128 exports components of each type in editor order, with new
// CircIds each session. Keep the original probe keys, including scope GND.
// Only modify the in-memory solver input, never the drawing.
export function bindPorts(xml: string, board: Board, resistorOrder: string[]): Plan {
	const step = Number(attr(xml.split('>')[0], 'reaStep'));
	if (!Number.isSafeInteger(step) || step <= 0 || step > 1e7)
		throw new Error('GPIO 联算步长须大于 0 且不超过 10 µs');
	const tags = xml.match(/<item\s[^>]+>/g) ?? [];
	const of = (type: string) => tags.filter(t => attr(t, 'itemtype') === type);
	const rows = of('Resistor');
	if (rows.length !== resistorOrder.length || rows.length !== board.resistors.length || new Set(resistorOrder).size !== rows.length)
		throw new Error('电阻实例对应关系不完整');
	const ids = new Map<string, string>();
	for (const [i, tag] of rows.entries()) {
		const uid = resistorOrder[i];
		const part = board.resistors.find(p => p.uid === uid);
		const name = attr(tag, 'CircId');
		if (!part || !/^Resistor-\d+$/.test(name) || part.ohms !== resistance(attr(tag, 'Resistance')) || [...ids.values()].includes(name))
			throw new Error('求解电阻与仿真页不一致');
		ids.set(uid, name);
	}
	const publicKeys = new Set(tags.map(t => attr(t, t.includes(' CircId=') ? 'CircId' : 'uid')));
	const meterKeys = of('Probe').map(t => attr(t, 'voltMes'));
	const serial = Math.max(0, ...Array.from(xml.matchAll(/(?:uid|CircId)="\w+-(\d+)"/g), m => Number(m[1])));
	const parts = new SimulideComponents(serial);
	const { ends, root } = connections(of('Connector'));
	const anchors = new Map<string, string>();
	const nets = new Map<string, string>();
	for (const r of board.resistors) {
		for (const [pad, suffix] of [[1, 'lPin'], [2, 'rPin']] as const) {
			const net = r.nets[pad];
			if (!/^wire-\d+$/.test(net))
				continue;
			const pin = `${ids.get(r.uid)}-${suffix}`;
			const other = anchors.get(net);
			if (!ends.has(pin) || (other && root(other) !== root(pin)))
				throw new Error(`${net} 电阻端点断开或重复`);
			const wire = root(pin);
			if (nets.has(wire) && nets.get(wire) !== net)
				throw new Error('回放端点与图上网络不一致');
			nets.set(wire, net);
			if (!other || meterKeys.includes(pin))
				anchors.set(net, pin);
		}
	}
	const drivers: Plan['drivers'] = [];
	const probes = new Map<string, string>();
	for (const [net, pin] of anchors) {
		const measured = of('Probe').find(t => attr(t, 'voltMes') === pin);
		const probe = measured ? `${attr(measured, 'CircId')}-${pin}` : parts.probe(pin);
		probes.set(net, probe);
		const ios = [...board.gpio].filter(([, name]) => name === net);
		if (!ios.length)
			continue;
		const branch = parts.add('Node', `Num="${ios.length + 2}"`);
		const original = ends.get(pin)!;
		xml = xml.replace(original, original.replace(`"${pin}"`, `"${branch}-0"`));
		parts.connect(`${branch}-1`, pin);
		for (const [i, [io]] of ios.entries()) {
			const { rail, gate, pin: output } = parts.output();
			const wire = parts.link(output, `${branch}-${i + 2}`);
			drivers.push({ io, net, rail, gate, wire, probe, mode: -1 });
		}
	}
	if (!drivers.length || drivers.length !== board.gpio.size)
		throw new Error('原生回放缺少已核对的 GPIO 端点');
	const offset = xml.indexOf('<item itemtype="Connector"');
	if (offset < 0)
		throw new Error('缺少求解连接');
	const circuit = [xml.slice(0, offset), ...parts.items, ...parts.connectors, xml.slice(offset)].join('\n');
	return {
		circuit,
		step,
		drivers,
		ids,
		publicKeys,
		meterKeys,
		contacts: new Map(),
		network: { board, probes, node: net => net, lights: [], aliases: new Map() },
	};
}
