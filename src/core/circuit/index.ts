import { ratingPins, rating, reverseRating } from '../devices/ratings.ts';
import { configurable, powerSettings } from '../devices/power.ts';
import { circuitKinds, hasCircuit } from '../devices/analog-models.ts';
import type { CircuitIR, CircuitModel, CircuitModels, CircuitPart, CircuitTarget, ControllerBinding, Identity, RuntimeCircuit, RuntimePart } from './types.ts';
import { CircuitError } from './types.ts';
import { canonicalNet, processorSupply, resolveTopology } from './topology.ts';

export * from './types.ts';
export { canonicalNet, resolveTopology } from './topology.ts';

function check(ok: unknown, code: string, path: string, detail: string): asserts ok {
	if (!ok) throw new CircuitError(code, path, detail);
}

function object(value: unknown, path: string, fields?: string[]): Record<string, unknown> {
	check(value && typeof value === 'object' && !Array.isArray(value), 'object', path, '应为对象');
	if (fields) {
		for (const key of Object.keys(value))
			check(fields.includes(key), 'field', `${path}.${key}`, '未定义的字段');
	}
	return value as Record<string, unknown>;
}

function name(value: unknown, path: string): string {
	check(typeof value === 'string' && value.trim() && !value.includes('\0'), 'name', path, '需要非空名称且不能含 NUL');
	return value;
}

// Repeated roles remain distinct. A repeated human-readable pin label alone
// does not require a suffix, e.g. the F103 has VDD, VDD2 and VDD3 roles.
export function modelTerminals(model: CircuitModel) {
	const keys = new Set<string>();
	const numbers = new Set<number>();
	const roles = new Map<string, number>();
	for (const pin of model.pins) roles.set(pin.role, (roles.get(pin.role) ?? 0) + 1);
	return model.pins.map(({ role, number }) => {
		const index = Number(number);
		const key = roles.get(role)! > 1 ? `${role}#${number}` : role;
		check(name(role, model.id) && Number.isInteger(index) && index >= 1 && index <= model.pins.length
			&& !numbers.has(index) && !keys.has(key), 'model_terminal', model.id, '模型端子声明冲突');
		numbers.add(index);
		keys.add(key);
		return { key, index, role };
	});
}

function supplyOf(value: unknown): CircuitIR['supply'] {
	const raw = object(value, 'supply', ['power', 'ground', 'volts']);
	const power = name(raw.power, 'supply.power');
	const ground = name(raw.ground, 'supply.ground');
	const volts = raw.volts;
	check(power !== ground && power !== 'GND' && canonicalNet(ground) !== '3V3' && canonicalNet(ground) !== '5V' && canonicalNet(power) !== '5V',
		'supply_short', 'supply', '电源与地必须用不同网络，保留 3V3、GND 和电源别名');
	check(typeof volts === 'number' && volts >= 3 && volts <= 3.6, 'supply_range', 'supply.volts', '当前模型仅支持 3.0～3.6 V');
	return { power, ground, volts };
}

function netOf(net: string, supply: CircuitIR['supply'], path: string) {
	if (net === supply.power) return '3V3';
	if (net === supply.ground) return 'GND';
	const canonical = canonicalNet(net);
	check(!(canonical === '3V3' && canonicalNet(supply.power) !== '3V3') && !(canonical === 'GND' && supply.ground !== 'GND'),
		'reserved_net', path, '网络与内部电源名冲突');
	return canonical;
}

function parameters(raw: Record<string, unknown>, category: string, path: string) {
	const { ohms, farads, henries, beta } = raw;
	for (const [key, kind] of [['ohms', 'resistor'], ['farads', 'capacitor'], ['henries', 'inductor'], ['beta', 'npn']])
		check(!(key in raw) || category === kind, 'parameter', `${path}.${key}`, '参数或单位与器件不符');
	if (configurable(String(raw.profile))) {
		try { return { power: powerSettings(String(raw.profile), raw.power) }; }
		catch (error) { throw new CircuitError('parameter', path + '.power', (error as Error).message); }
	}
	check(!('power' in raw), 'parameter', path + '.power', '该器件没有可设置的电源参数');
	if (category === 'resistor') {
		check(typeof ohms === 'number' && (ohms === 0 || (ohms >= 0.001 && ohms <= 1e8)),
			'parameter', path + '.ohms', '电阻需为 0 或 0.001～100000000 Ω');
		return { ohms };
	}
	if (category === 'capacitor') {
		check(typeof farads === 'number' && farads >= 1e-12 && farads <= 0.01, 'parameter', path + '.farads', '电容范围 1 pF～10 mF');
		return { farads };
	}
	if (category === 'inductor') {
		check(typeof henries === 'number' && henries >= 1e-9 && henries <= 100, 'parameter', path + '.henries', '电感范围 1 nH～100 H');
		return { henries };
	}
	if (category === 'npn') {
		check(typeof beta === 'number' && Number.isFinite(beta) && beta > 0, 'parameter', path + '.beta', '电流增益需为正数');
		return { beta };
	}
	return {};
}

const kinds = new Map(Object.entries({ ...circuitKinds, sensor: 'sensor', connector: 'connector', display: 'display', source: 'source', storage: 'storage' }));

export function assembleCircuit(input: unknown, models: CircuitModels) {
	const raw = object(input, 'circuit', ['version', 'supply', 'parts', 'omitted']);
	check(raw.version === 1, 'version', 'version', '仅支持 CircuitIR v1');
	const supply = supplyOf(raw.supply);
	const omitted = raw.omitted === undefined ? [] : raw.omitted;
	check(Array.isArray(raw.parts), 'parts', 'parts', '缺少器件数组');
	check(Array.isArray(omitted), 'omitted', 'omitted', '未建模项应为数组');
	const ids = new Set<string>();
	function identity(value: Record<string, unknown>, path: string): Identity {
		const uid = name(value.uid, path + '.uid');
		check(!ids.has(uid), 'duplicate_uid', path + '.uid', '重复实例 ' + uid);
		ids.add(uid);
		return { uid, ref: name(value.ref, path + '.ref') };
	}

	const parts: RuntimePart[] = [];
	const controllers: ControllerBinding[] = [];
	const declared: CircuitPart[] = [];
	const groups = { led: [] as RuntimePart[], resistor: [] as RuntimePart[], switch: [] as RuntimePart[], sensor: [] as RuntimePart[] };
	for (const [i, value] of raw.parts.entries()) {
		const path = `parts[${i}]`;
		const item = object(value, path, ['uid', 'ref', 'profile', 'version', 'terminals', 'power', 'maxVolts', 'maxReverseMa', 'ohms', 'farads', 'henries', 'beta']);
		const id = identity(item, path);
		const profile = name(item.profile, path + '.profile');
		let model: CircuitModel;
		let target: CircuitTarget | undefined;
		try {
			model = models.definition(profile);
			if (model.category === 'mcu') target = models.targets.get(profile);
		}
		catch {
			throw new CircuitError('missing_model', path + '.profile', `${id.uid} 缺少模型或目标 ${profile}`);
		}
		check(model.id === profile && model.version === item.version, 'model_version', path + '.version', `${id.uid} 与 ${profile} 模型版本不符`);
		const kind = target?.label ?? kinds.get(model.category);
		check(kind, 'category', path + '.profile', '未接入器件类别 ' + model.category);
		const supplied = { ...object(item.terminals, path + '.terminals') };
		const pins = modelTerminals(model);
		const added = target?.legacyOmitted;
		if (added?.every(key => !Object.hasOwn(supplied, key)))
			for (const key of added) supplied[key] = null;
		const known = new Set(pins.map(p => p.key));
		for (const key of Object.keys(supplied))
			check(known.has(key), 'terminal', path + '.terminals.' + key, `${id.uid} 未知端子 ${key}`);
		const nets = [''];
		const gpio = new Map<number, string>();
		for (const { key, index, role } of pins) {
			const at = path + '.terminals.' + key;
			check(Object.hasOwn(supplied, key), 'terminal', at, `${id.uid} 缺端子 ${key}，悬空请用 null`);
			const net = supplied[key];
			const io = target?.terminals.get(role);
			nets[index] = net === null ? `\0${id.uid}.${index}` : netOf(name(net, at), supply, at);
			if (io !== undefined && net !== null) {
				check(!gpio.has(io), 'gpio', at, `${id.uid} 多个端子映射到同一 GPIO`);
				gpio.set(io, nets[index]);
			}
		}
		const ratingPair = ratingPins(model);
		let limit;
		try { limit = rating(item.maxVolts, ratingPair); }
		catch (e) { throw new CircuitError('parameter', path + '.maxVolts', (e as Error).message); }
		let reverse;
		try { reverse = reverseRating(item.maxReverseMa, model.category); }
		catch (e) { throw new CircuitError('parameter', path + '.maxReverseMa', (e as Error).message); }
		const params = { ...parameters(item, model.category, path), ...limit, ...reverse };
		if (kind === 'RAIL') nets.push('GND');
		const part = { ...id, profile, model: kind, nets, ...params, ...(ratingPair && { ratingPins: ratingPair }) };
		parts.push(part);
		if (target) controllers.push({ part, gpio, supply: processorSupply(model, target) });
		else if (Object.hasOwn(groups, model.category)) groups[model.category as keyof typeof groups].push(part);
		declared.push({ ...id, profile, version: model.version, terminals: { ...supplied } as CircuitPart['terminals'], ...params });
	}
	const missing = omitted.map((value, i) => {
		const path = `omitted[${i}]`;
		return identity(object(value, path, ['uid', 'ref']), path);
	});
	const analog = !controllers.length && hasCircuit(parts);
	check(controllers.length || analog, 'controller', 'parts', '需要已建模的主控或模拟电路');
	const circuit: CircuitIR = { version: 1, supply, parts: declared, omitted: missing };
	const board: RuntimeCircuit = {
		parts, omitted: missing, controllers, ...(analog && { analog }), mcu: controllers[0]?.part ?? parts[0], gpio: controllers[0]?.gpio ?? new Map<number, string>(),
		leds: groups.led, switches: groups.switch, resistors: groups.resistor, sensors: groups.sensor,
		warnings: missing.map(p => `${p.ref} (${p.uid}) 未建模，按开路处理`), pinSimulation: true,
	};
	resolveTopology(board, new Set(), models.targets);
	return { circuit, board, electrical: { vdd: supply.volts, resistance: new Map<string, number>() } };
}

export function validateCircuit(input: unknown, models: CircuitModels): CircuitIR {
	return assembleCircuit(input, models).circuit;
}
