import type { Board } from './board.ts';
import { resolveSupplyTopology } from '../../core/circuit/topology.ts';
import { connectedPad } from './instrument.ts';
import { SimulideComponents } from './simulide-components.ts';

// coordinate() has already checked the paired sheet. Build one junction per
// electrical net, never by pairing neighbouring components or matching counts.
export function standalonePlan(board: Board) {
	const xml = new SimulideComponents();
	const { root, high, low } = resolveSupplyTopology(board, new Set());
	const nets = new Map<string, { pin: string; source: boolean }[]>();
	const aliases = new Map<string, string>();
	const ids = new Map<string, string>();
	const contacts = new Map<string, string>();
	const lamps = new Map<string, string>();
	const seen = new Set<string>();
	const node = (name: string) => {
		const net = root(name);
		return net === high ? '3V3' : net === low ? 'GND' : net;
	};
	function attach(name: string, pin: string, source = false) {
		const net = node(name);
		const group = nets.get(net) ?? [];
		group.push({ pin, source });
		nets.set(net, group);
	}

	for (const part of [...board.resistors, ...board.leds, ...board.switches]) {
		if (!part.uid || seen.has(part.uid))
			throw new Error('器件实例缺失或重复');
		seen.add(part.uid);
		for (const net of part.nets.slice(1)) {
			if (net !== node(net))
				aliases.set(net, node(net));
			if (net?.startsWith('\0') || ['3V3', 'GND'].includes(net))
				continue;
			if (!/^wire-\d+$/.test(net) || !board.wires[Number(net.slice(5))])
				throw new Error(`${part.ref ?? part.uid} 端点未连接到有效网络、电源或地`);
		}
	}
	// Stable channel allocation across a reordered editor response.
	const resistors = [...board.resistors].sort((a, b) => a.uid.localeCompare(b.uid));
	for (const { uid, ref, ohms, nets: n } of resistors) {
		// Zero-ohm links are already merged by resolveSupplyTopology.
		if (ohms === 0)
			continue;
		if (ohms === undefined || !Number.isFinite(ohms) || ohms < 1 || ohms > 1e8)
			throw new Error(`${ref} 联算支持 0 Ω 跳线或 1 Ω～100 MΩ 电阻`);
		const id = xml.resistor(ohms);
		ids.set(uid, id);
		attach(n[1], `${id}-lPin`);
		attach(n[2], `${id}-rPin`);
	}
	for (const { uid, nets: n } of board.switches) {
		const gate = xml.contact();
		contacts.set(uid, gate);
		attach(n[1], `${gate}-pinP0`);
		attach(n[3], `${gate}-switch0pinN`);
	}
	for (const { uid, nets: n } of board.leds) {
		const led = xml.led();
		lamps.set(uid, led);
		attach(n[2], `${led}-lPin`);
		attach(n[1], `${led}-rPin`);
	}
	const pads = [...board.gpio].map(([io, name]) => {
		connectedPad(board, io);
		const { rail, gate, pin } = xml.output();
		attach(name, pin, true);
		return { io, net: node(name), rail, gate, pin };
	});
	// A powered MCU can run without any connected signal pads. Keep the
	// two supply components without inventing a dummy load or a GPIO.
	const rail = xml.add('Rail', 'Voltage="3.3 V"');
	const ground = xml.add('Ground');
	if (nets.has('3V3'))
		attach('3V3', `${rail}-outnod`);
	if (nets.has('GND'))
		attach('GND', `${ground}-Gnd`);

	const wires = new Map<string, string>();
	const probes = new Map<string, string>();
	for (const [net, pins] of nets) {
		const junction = xml.add('Node', `Num="${pins.length}"`);
		for (const [index, { pin, source }] of pins.entries()) {
			const end = `${junction}-${index}`;
			// Current is positive into a load and out of an MCU pad.
			wires.set(pin, source ? xml.link(pin, end) : xml.link(end, pin));
		}
		probes.set(net, xml.probe(pins[0].pin));
	}
	const drivers = pads.map(({ pin, net, ...pad }) => ({ ...pad, net, wire: wires.get(pin)!, probe: probes.get(net)!, mode: -1 }));
	const lights = board.leds.map(({ uid, ref, nets: n }) => {
		const led = lamps.get(uid)!;
		return { uid, ref, led, a: node(n[2]), b: node(n[1]), wire: wires.get(`${led}-lPin`)! };
	});
	const circuit = [
		'<circuit version="1.2.0-RC1" rev="2300" stepSpeed="1" NLsteps="100000" reaStep="10000000" animate="0">',
		'<item itemtype="Ammeter" uid="Ammeter-1"/>',
		...xml.items,
		...xml.connectors,
		'</circuit>',
	].join('\n');
	return {
		circuit,
		step: 10000000,
		drivers,
		ids,
		contacts,
		publicKeys: new Set<string>(),
		meterKeys: [] as string[],
		network: { board, node, probes, lights, aliases },
	};
}

export type StandaloneNetwork = ReturnType<typeof standalonePlan>['network'];
