import { isSource, ownedRails, regulatorSpec, type Supply } from '../devices/power.ts';
import { checkConverter, isConverter } from '../devices/converter.ts';
import type { CircuitModel, CircuitModels, CircuitTarget, ProcessorSupply, RuntimeCircuit } from './types.ts';
import { CircuitError } from './types.ts';

const aliases = ['+3V3', '+3.3V', '3.3V'];
export function canonicalNet(net: string) {
	return aliases.includes(net) ? '3V3' : net === '+5V' ? '5V' : net;
}

// This connectivity view is for supply checks and DC analysis. It must not
// replace the physical 0 Ω and contact branches in the transient network.
export function resolveSupplyTopology(
	board: Pick<RuntimeCircuit, 'resistors' | 'switches'> & Partial<Pick<RuntimeCircuit, 'controllers' | 'parts'>>,
	closed: ReadonlySet<string>,
) {
	const parts = board.parts ?? [];
	const owned = ownedRails(parts);
	const parent = new Map<string, string>();
	function root(net: string): string {
		let node = net;
		while (parent.has(node)) node = parent.get(node)!;
		if (node !== net) parent.set(net, node);
		return node;
	}
	function join(a: string, b: string, uid: string, ref = uid) {
		const x = root(a);
		const y = root(b);
		if (x === y) return;
		parent.set(x, y);
		for (const [a, b] of [['3V3', 'GND'], ['5V', 'GND'], ['5V', '3V3']]) {
			if (!owned.has(a) && !owned.has(b) && root(a) === root(b))
				throw new CircuitError('supply_short', uid, ref + ' · ' + a + ' 与 ' + b + ' 短路，请检查开关与 0Ω 跳线');
		}
	}
	for (const alias of aliases) join(alias, '3V3', 'supply');
	join('+5V', '5V', 'supply');
	for (const { uid, ref, nets, ohms } of board.resistors)
		if (ohms === 0) join(nets[1], nets[2], uid, ref);
	for (const { uid, ref, nets } of board.switches) {
		join(nets[1], nets[2], uid, ref);
		join(nets[3], nets[4], uid, ref);
		if (closed.has(uid)) join(nets[1], nets[3], uid, ref);
	}
	// Re-check on contact closure as well as at initial assembly.
	const high = root('3V3'), low = root('GND'), five = root('5V');
	const rails = new Map<string, number>();
	if (!owned.has('3V3')) rails.set(high, 3.3);
	if (!owned.has('5V')) rails.set(five, 5);
	const fixed = new Set(rails.keys());
	const fail = (p: typeof parts[number], detail: string) => { throw new CircuitError('supply_short', p.uid, p.ref + ' · ' + detail); };
	for (const p of parts) {
		const [, pos, ground] = p.nets.map(root);
		if (isSource(p) || p.model === 'ELOAD') {
			if (ground !== low || p.nets[1].startsWith('\0')) fail(p, '请连接供电端与 GND');
			if (isSource(p)) {
				if (pos === low || rails.has(pos)) fail(p, '供电端和地短路或存在重复电源');
				rails.set(pos, (p.power as Supply).volts);
			}
		}
		if (p.model === 'HIGH' && (ground !== low || root(p.nets[4]) === low || root(p.nets[4]) === pos))
			fail(p, '请检查高侧开关的 GND 与 SW，输出不能直连输入或地');
	}
	const regulators = parts.filter(p => p.model === 'LDO');
	const positive = (net: string) => rails.has(root(net));
	for (const p of regulators) {
		const spec = regulatorSpec(p.profile);
		const out = root(p.nets[spec.output]);
		if (root(p.nets[spec.ground]) !== low || out === low || rails.has(out) || out === root(p.nets[spec.input]))
			fail(p, 'GND 应接地，OUT 不能和输入或固定电源相连，请排查对地短路');
	}
	for (let i = 0; i < regulators.length; i++) {
		const before = rails.size;
		for (const p of regulators) {
			const spec = regulatorSpec(p.profile);
			const vin = rails.get(root(p.nets[spec.input]));
			if (vin === undefined) continue;
			if (vin > spec.maxVin) fail(p, '输入超过模型上限 ' + spec.maxVin + ' V');
			rails.set(root(p.nets[spec.output]), Math.min(vin, spec.volts));
		}
		if (rails.size === before) break;
	}
	for (const { part } of board.controllers ?? [])
		if (part.nets.slice(1).some(n => (rails.get(root(n)) ?? 0) > 3.6))
			throw new CircuitError('supply_pin', part.uid, part.ref + ' 不能直接接 5V 或更高电压，请检查电源与信号电平');
	const outputs = new Map<string, string>();
	for (const part of board.parts ?? []) {
		const { uid, ref, nets, model } = part;
		if (isConverter(part)) checkConverter(part, board.parts!, root);
		if (model === 'OPAMP') {
			if (!positive(nets[3]) || root(nets[4]) !== low)
				throw new CircuitError('supply_pin', uid, ref + ' · 运放 VCC 接 3V3 或 5V，GND 接地');
			if (positive(nets[5]) || root(nets[5]) === low)
				throw new CircuitError('supply_short', uid, ref + ' · 运放 OUT 与电源或地短路');
		}
		if (model === 'NE555') {
			const supply = rails.get(root(nets[8])) ?? 0;
			if (root(nets[1]) !== low || supply < 4.5 || supply > 16)
				fail(part, 'NE555 需要 8 脚接 5V 或有效电源，1 脚接 GND');
		}
		const output = model === 'OPAMP' || isConverter(part) ? nets[5] : model === 'NE555' ? nets[3]
			: model === 'LDO' ? nets[regulatorSpec(part.profile).output] : model === 'HIGH' ? nets[4] : undefined;
		if ((model === 'HIGH' || isConverter(part)) && output && positive(output)) fail(part, 'SW 与电源短路');
		if (output) {
			const net = root(output);
			if (outputs.has(net))
				throw new CircuitError('supply_short', uid, ref + ' 与 ' + outputs.get(net) + ' 的输出端直连');
			outputs.set(net, ref);
		}
		if (model === 'NMOS' && positive(nets[3]))
			throw new CircuitError('supply_short', uid, ref + ' · 低侧开关 D 直连电源，导通时会短路，请串入负载');
		if (model === 'NE555' && (positive(nets[3]) || root(nets[3]) === low || positive(nets[7])))
			throw new CircuitError('supply_short', uid, ref + ' · OUT 或 DISCH 有短路风险，请检查负载与定时电阻');
	}
	return { root, high, low, rails, fixed };
}

// A package may also require EN, NRST, VBAT, BOOT or EP. Only the
// representative physical supply pair carries the lumped core current.
export function processorSupply(model: CircuitModel, target: CircuitTarget): ProcessorSupply | undefined {
	const pin = (indices: readonly number[], name: RegExp) =>
		indices.find(i => model.pins.some(p => Number(p.number) === i && name.test(p.role))) ?? indices[0];
	const positive = pin(target.power, /^(VDD|VCC|3V3)\d*$/);
	const negative = pin(target.ground, /^(GND|VSS)\d*$/);
	if (!positive || !negative) return;
	return { positive, negative, nominalMa: target.nominalMa ?? 20 };
}

export function resolveTopology(
	board: Pick<RuntimeCircuit, 'resistors' | 'switches' | 'controllers' | 'pinSimulation'> & Partial<Pick<RuntimeCircuit, 'parts'>>,
	closed: ReadonlySet<string>, targets: CircuitModels['targets'],
) {
	const { root, high, low, rails, fixed } = resolveSupplyTopology(board, closed);
	// A floating network named 3V3 is not a valid logic source.
	const logic = fixed.has(high) ? high : '\0logic-supply';
	const supplyRoot = (net: string) => {
		const nominal = rails.get(root(net)) ?? 0;
		return nominal >= 3 && nominal <= 3.6 ? logic : root(net);
	};
	for (const { part } of board.controllers) {
		const target = targets.get(part.profile);
		const required = target.power.find(i => supplyRoot(part.nets[i]) !== logic)
			?? target.ground.find(i => root(part.nets[i]) !== low)
			?? target.optionalGround?.find(i => !part.nets[i]?.startsWith('\0') && root(part.nets[i]) !== low);
		if (required !== undefined)
			throw new CircuitError('supply_pin', `${part.uid}.nets[${required}]`,
				`${part.ref} ${target.supplyHint ?? '需将 3V3、EN 直连电源，GND、EP 接地'}`);
	}
	if (board.controllers.length > 1 && !board.pinSimulation)
		throw new CircuitError('unsupported_controllers', 'controllers', '多主控需要逐位电气内核');
	return { root, high: logic, low, supplyRoot, fixed };
}
