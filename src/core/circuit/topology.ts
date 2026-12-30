import type { CircuitModels, RuntimeCircuit } from './types.ts';
import { CircuitError } from './types.ts';

const aliases = ['+3V3', '+3.3V', '3.3V'];
export function canonicalNet(net: string) {
	return aliases.includes(net) ? '3V3' : net;
}

// This connectivity view is for supply checks and DC analysis. It must not
// replace the physical 0 Ω and contact branches in the transient network.
export function resolveSupplyTopology(
	board: Pick<RuntimeCircuit, 'resistors' | 'switches'>,
	closed: ReadonlySet<string>,
) {
	const parent = new Map<string, string>();
	function root(net: string): string {
		let node = net;
		while (parent.has(node)) node = parent.get(node)!;
		if (node !== net) parent.set(net, node);
		return node;
	}
	function join(a: string, b: string, uid: string) {
		const x = root(a);
		const y = root(b);
		if (x === y) return;
		parent.set(x, y);
		if (root('3V3') === root('GND'))
			throw new CircuitError('supply_short', uid, '3V3 与 GND 短路，请检查开关与 0Ω 跳线');
	}
	for (const alias of aliases) join(alias, '3V3', 'supply');
	for (const { uid, nets, ohms } of board.resistors)
		if (ohms === 0) join(nets[1], nets[2], uid);
	for (const { uid, nets } of board.switches) {
		join(nets[1], nets[2], uid);
		join(nets[3], nets[4], uid);
		if (closed.has(uid)) join(nets[1], nets[3], uid);
	}
	return { root, high: root('3V3'), low: root('GND') };
}

export function resolveTopology(
	board: Pick<RuntimeCircuit, 'resistors' | 'switches' | 'controllers' | 'pinSimulation'>,
	closed: ReadonlySet<string>, targets: CircuitModels['targets'],
) {
	const { root, high, low } = resolveSupplyTopology(board, closed);
	for (const { part } of board.controllers) {
		const target = targets.get(part.profile);
		const required = target.power.find(i => root(part.nets[i]) !== high)
			?? target.ground.find(i => root(part.nets[i]) !== low)
			?? target.optionalGround?.find(i => !part.nets[i]?.startsWith('\0') && root(part.nets[i]) !== low);
		if (required !== undefined)
			throw new CircuitError('supply_pin', `${part.uid}.nets[${required}]`,
				`${part.ref} ${target.supplyHint ?? '需将 3V3、EN 直连电源，GND、EP 接地'}`);
	}
	if (board.controllers.length > 1 && !board.pinSimulation)
		throw new CircuitError('unsupported_controllers', 'controllers', '多主控需要逐位电气内核');
	return { root, high, low };
}
