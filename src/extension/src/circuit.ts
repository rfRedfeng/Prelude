import type { Electrical } from '../../core/circuit/types.ts';
import type { Branch } from '../../core/solver/solver.ts';
import type { Board } from './board.ts';
import { resolveTopology } from '../../core/circuit/topology.ts';
import { storageModule } from '../../core/devices/catalogue.ts';
import { checkPinModule } from '../../core/devices/pin-module.ts';
import { displayWiring } from '../../core/devices/displays.ts';
import { checkSerialPins } from '../../core/devices/serial-device.ts';
import { nodesOf } from '../../core/solver/network.ts';
import { voltages } from '../../sensor-sdk/nodal.mjs';
import { targets } from './firmware.ts';
import { definition, isSerialProfile, serialPins } from './registry.ts';
import { sensorWiring } from './signals/wiring.ts';

// Phase 1 DC teaching model. No stored charge, transient or device timing model.
export type { Branch, Electrical };
export const defaults = (): Electrical => ({ vdd: 3.3, resistance: new Map() });
const VF = 2;
const RD = 10;
const ROUT = 30;
// Compatibility export for callers of the original LED model.
export { visibleMA } from '../../sensor-sdk/components.mjs';

export function solve(board: Board, closed: Set<string>, out: number, enabled: number, settings = defaults()) {
	const { vdd: VDD, resistance } = settings;
	if (!Number.isFinite(VDD) || VDD < 3 || VDD > 3.6)
		throw new Error('当前教学模型供电范围为 3.0～3.6 V');
	for (const [uid, r] of resistance) {
		if (!board.resistors.find(p => p.uid === uid)?.ohms || !Number.isFinite(r) || r < 0.001 || r > 1e8)
			throw new Error('仅可调整非零电阻，范围 0.001 Ω～100 MΩ');
	}
	const { root, high, low, supplyRoot, fixed: ideal } = resolveTopology(board, closed, targets);
	const { devices: wirings, warnings: issues } = sensorWiring(board, supplyRoot, high, low);
	const displays = displayWiring(board, supplyRoot, high, low, definition);
	for (const [uid, wiring] of displays.devices)
		wirings.set(uid, wiring);
	issues.push(...displays.warnings);
	// Validate only hard electrical constraints. Neither the GPIO numbers
	// nor the direction of a UART can be inferred from the diagram.
	for (const part of board.parts) {
		const storage = storageModule(part.profile);
		if (storage)
			issues.push(...checkPinModule(storage, board, part, supplyRoot, high, low, definition));
		else if (isSerialProfile(part.profile))
			issues.push(...checkSerialPins(board, part, serialPins(part), { root: supplyRoot, high, low }));
	}
	const wiring = board.sensors.length === 1 ? wirings.get(board.sensors[0].uid) : undefined;
	const fixed = new Map([[low, 0]]);
	if (ideal.has(high)) fixed.set(high, VDD);
	if (ideal.has(root('5V'))) fixed.set(root('5V'), 5);
	const nodes = new Set([...nodesOf(board)].map(root));
	const branches: Branch[] = [];
	for (const { uid, nets: n, ohms } of board.resistors) {
		if (ohms)
			branches.push({ a: root(n[1]), b: root(n[2]), r: resistance.get(uid) ?? ohms, drop: 0 });
	}
	const drivers = new Map(fixed);
	for (const [io, net] of board.gpio) {
		if (io >= 32 || !(enabled & (1 << io)))
			continue;
		const a = root(net);
		const v = (out & (1 << io)) ? VDD : 0;
		if (drivers.has(a) && drivers.get(a) !== v)
			throw new Error(`GPIO${io} 存在输出冲突或短路`);
		drivers.set(a, v);
		branches.push({ a, b: v ? high : low, r: ROUT, drop: 0 });
	}
	// Only resistively driven nodes are reliable digital inputs.
	const driven = new Set(drivers.keys());
	let previous = 0;
	while (previous !== driven.size) {
		previous = driven.size;
		for (const { a, b } of branches) {
			if (driven.has(a))
				driven.add(b);
			if (driven.has(b))
				driven.add(a);
		}
	}
	const leds = board.leds.map(p => ({ a: root(p.nets[2]), b: root(p.nets[1]), r: RD, drop: VF }));
	let active: Branch[] = [];
	for (let k = 0; k < 24; k++) {
		const v = voltages(fixed, nodes, branches.concat(active));
		const overdrive = (d: Branch) => v.get(d.a)! - v.get(d.b)! - VF;
		// Use the transient solver's exact knee. With a floating cathode
		// the active solution can sit less than 1 nV above VF, so an epsilon
		// here would repeatedly remove and reinsert the same diode.
		const next = leds.filter(d => overdrive(d) > 0);
		if (next.length !== active.length || next.some((d, i) => d !== active[i])) {
			active = next;
			continue;
		}
		const currents = new Map(board.leds.map((p, i) => [p.uid, Math.max(0, overdrive(leds[i])) * 1000 / RD]));
		const levels = new Map<number, boolean>();
		const warnings = [...board.warnings, ...issues];
		for (const [io, net] of board.gpio) {
			const node = root(net);
			const volts = v.get(node)!;
			if (!driven.has(node)) {
				warnings.push(`GPIO${io} 高阻，未注入`);
			}
			else if (!board.pinSimulation && volts > VDD * 0.3 && volts < VDD * 0.7) {
				const message = `GPIO${io} 落入不确定区 ${volts.toFixed(2)} V`;
				if (!board.portSimulation)
					throw new Error(message);
				// Keep the analog reading. Only the electrical engine can provide
				// feedback after the independent page starts driving the pin.
				warnings.push(`${message}，未注入`);
			}
			else {
				levels.set(io, volts >= VDD * 0.7);
			}
		}
		// Positive current leaves the pad. High impedance is an open circuit,
		// and the regularization used by the matrix is never a meter reading.
		const ports = new Map([...board.gpio].map(([io, net]) => {
			const drive = io < 32 && (enabled & (1 << io)) ? (out & (1 << io) ? VDD : 0) : null;
			const volts = driven.has(root(net)) ? v.get(root(net))! : null;
			const ma = drive === null || volts === null ? 0 : (drive - volts) * 1000 / ROUT;
			return [io, { drive, volts, ma: Math.abs(ma) < 1e-7 ? 0 : ma }];
		}));
		const loads = board.resistors.map(({ uid, nets, ohms }) => {
			const r = resistance.get(uid) ?? ohms!;
			const [a, b] = [root(nets[1]), root(nets[2])];
			const drop = driven.has(a) && driven.has(b) ? v.get(a)! - v.get(b)! : null;
			return { uid, r, drop, ma: drop === null || !r ? null : drop * 1000 / r };
		});
		return { levels, currents, warnings, wiring, wirings, issues, ports, loads };
	}
	throw new Error('LED 工作点未收敛');
}
