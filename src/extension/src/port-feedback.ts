import type { BranchReading } from '../../core/solver/solver.ts';
import type { StandaloneNetwork } from './standalone.ts';
import { resolveSupplyTopology } from '../../core/circuit/topology.ts';
import { floatingNodes } from '../../sensor-sdk/nodal.mjs';

export interface PadDrive { io: number; net: string; mode: number }

// An ideal contact or a zero-ohm link can short two sources. Ordinary
// resistors are conductive for voltage reference, not for this check.
export function checkSources(network: StandaloneNetwork, closed: Set<string>, pads: PadDrive[]) {
	const { root, high, low } = resolveSupplyTopology(network.board, closed);
	const fixed = new Map([[high, 1], [low, 0]]);
	for (const { io, mode } of pads) {
		if (mode < 0)
			continue;
		const net = root(network.board.gpio.get(io)!);
		if (fixed.has(net) && fixed.get(net) !== mode)
			throw new Error(`GPIO${io} 存在输出冲突或短路`);
		fixed.set(net, mode);
	}
}

// SimulIDE can report a numeric voltage even on a completely floating
// island. Use the actual conducting paths to qualify the measured channels.
// No voltages or currents are synthesized here.
export class PortFeedback {
	private network: StandaloneNetwork;
	private nets: Set<string>;
	private resistors: { a: string; b: string }[];
	private floating = new Set<string>();
	readonly nodes = new Map<string, number>([['3V3', 3.3], ['GND', 0]]);
	readonly currents = new Map<string, number>();

	constructor(network: StandaloneNetwork) {
		this.network = network;
		this.nets = new Set(network.probes.keys());
		this.resistors = network.board.resistors.filter(r => r.ohms).map(({ nets }) => ({
			a: network.node(nets[1]),
			b: network.node(nets[2]),
		}));
	}

	update(pads: PadDrive[], closed: Set<string>, sample: (key: string) => number) {
		const { board, node, probes, lights } = this.network;
		const fixed = new Map([['3V3', 3.3], ['GND', 0]]);
		for (const { net, mode } of pads) {
			if (mode >= 0)
				fixed.set(net, mode * 3.3);
		}
		const links = this.resistors.slice();
		for (const { uid, nets } of board.switches) {
			if (closed.has(uid))
				links.push({ a: node(nets[1]), b: node(nets[3]) });
		}
		for (const lamp of lights) {
			const ma = sample(lamp.wire) * 1000;
			// Wire currents at equal potential have nanampere roundoff.
			const current = ma > 1e-5 ? ma : 0;
			this.currents.set(lamp.uid, current);
			if (current)
				links.push(lamp);
		}
		floatingNodes(fixed, this.nets, links, this.floating);
		for (const [net, key] of probes) {
			if (this.floating.has(net))
				this.nodes.delete(net);
			else this.nodes.set(net, sample(key));
		}
		// Recorders address the original sheet nets, including both ends
		// of each zero-ohm link and both pads of a switch contact.
		for (const [alias, net] of this.network.aliases) {
			const volts = this.nodes.get(net);
			if (volts === undefined)
				this.nodes.delete(alias);
			else this.nodes.set(alias, volts);
		}
	}

	voltage(a: string, b: string) {
		const v1 = this.nodes.get(this.network.node(a));
		const v2 = this.nodes.get(this.network.node(b));
		return v1 === undefined || v2 === undefined ? null : v1 - v2;
	}

	measurements(selected?: ReadonlySet<string>) {
		const result: BranchReading[] = [];
		for (const { uid, ref, a, b } of this.network.lights) {
			if (!this.currents.has(uid) || (selected && !selected.has(uid)))
				continue;
			const drop = this.voltage(a, b);
			result.push({ uid, ref, path: 'A → K', drop, ma: drop === null ? null : this.currents.get(uid)! });
		}
		return result;
	}
}
