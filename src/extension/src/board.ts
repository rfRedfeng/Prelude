import { ratingPins } from '../../core/devices/ratings.ts';
import { configurable, powerSettings, type Power } from '../../core/devices/power.ts';
import { processorSupply } from '../../core/circuit/topology.ts';
import type { ProcessorSupply } from '../../core/circuit/types.ts';
import { circuitKinds, hasCircuit, isAnalog } from '../../core/devices/analog-models.ts';
import { targets } from './firmware.ts';
import { comProfile, definition, deviceModel, isSerialProfile, mqttProfile, resolve, sensorAdapter } from './registry.ts';

export interface Point { x: number; y: number }
export type SymbolInstance = Point & {
	id: string;
	uid: string;
	ref: string;
	rotation: number;
	mirror: boolean;
	pins: Array<Point & { number: string }>;
};
export interface Component {
	power?: Power;
	props: Record<string, string>;
	pinInfoMap: Record<string, { number: string; name: string; net: string }>;
}
export interface Wire {
	line: number[] | number[][];
	net: string;
	supply?: Point & { rotation: number };
}
export type Part = SymbolInstance & {
	props: Component['props'];
	// Model pin number -> original symbol pin number. Absent optional pins
	// have no physical anchor and keep their own isolated node in nets.
	physical?: Record<string, string>;
	nets: string[];
	model: string;
	profile: string;
	power?: Power;
	maxVolts?: number;
	maxReverseMa?: number;
	ratingPins?: [number, number];
	ohms?: number;
	farads?: number;
	henries?: number;
	beta?: number;
};
export interface ControllerBinding {
	supply?: ProcessorSupply;
	part: Part;
	gpio: Map<number, string>;
}
export interface Board {
	parts: Part[];
	/** Explicitly acknowledged open-circuit symbols, never stamped into the solver. */
	omitted?: Part[];
	/** Paused MCUs keep their image identity but do not participate electrically. */
	suspended?: Part[];
	wires: Wire[];
	controllers: ControllerBinding[];
	/** Anchor for the persisted page index and older single-controller sessions. */
	mcu: Part;
	gpio: Map<number, string>;
	leds: Part[];
	sensors: Part[];
	switches: Part[];
	resistors: Part[];
	warnings: string[];
	pinSimulation?: boolean;
	analog?: boolean;
	powerPads?: Array<Point & { net: string }>;
	instrumentOrigins?: Point[];
	titleBlock?: Point & { width: number; height: number; position: number };
	/** Port feedback is sampled by the independent electrical engine after preflight. */
	portSimulation?: boolean;
}

const categoryNames = new Map(Object.entries({ ...circuitKinds, display: 'display', source: 'source', storage: 'storage' }));
const connectorNames = new Map([[mqttProfile, 'MQTT'], [comProfile, 'COM']]);

export function resistance(value: string) {
	const match = /^(\d+(?:\.\d+)?)(?:([RKM])(\d*))?(?:Ω|ohms?)?$/i.exec((value || '').replace(/\s/g, ''));
	if (!match || (match[3] && match[1].includes('.')))
		throw new Error(`阻值无效 ${value}`);
	const scale: Record<string, number> = { '': 1, 'R': 1, 'r': 1, 'k': 1e3, 'K': 1e3, 'M': 1e6, 'm': 1e-3 };
	const r = Number(match[1] + (match[3] ? `.${match[3]}` : '')) * scale[match[2] || ''];
	if (!Number.isFinite(r) || (r > 0 && r < 0.001) || r > 1e8)
		throw new Error(`阻值超出范围 ${value}`);
	return r;
}

export function capacitance(value: string) {
	const m = /^(\d+(?:\.\d+)?)([pnuμµm]?)[fF]?$/.exec((value || '').replace(/\s/g, ''));
	const units: Record<string, number> = { '': 1, 'p': 1e-12, 'n': 1e-9, 'u': 1e-6, 'μ': 1e-6, 'µ': 1e-6, 'm': 1e-3 };
	const f = m && Number(m[1]) * units[m[2]];
	if (!f || f < 1e-12 || f > 0.01)
		throw new Error('电容需要明确标称值，支持 1 pF ～ 10 mF');
	return f;
}

export function inductance(value: string) {
	const m = /^(\d+(?:\.\d+)?)([nuμµm]?)[hH]?$/.exec((value || '').replace(/\s/g, ''));
	const units: Record<string, number> = { '': 1, 'n': 1e-9, 'u': 1e-6, 'μ': 1e-6, 'µ': 1e-6, 'm': 1e-3 };
	const l = m && Number(m[1]) * units[m[2]];
	if (!l || l < 1e-9 || l > 100)
		throw new Error('电感需要明确标称值，支持 1 nH ～ 100 H');
	return l;
}

export function extraParts(board: Board) {
	return (board.parts ?? []).filter(p => isAnalog(p.model) || p.model === 'display' || p.model === 'source' || p.model === 'storage' || isSerialProfile(p.profile));
}

export function originalParts(board: Board) {
	return [...(board.controllers?.map(c => c.part) ?? [board.mcu]), ...(board.sensors ?? []), ...extraParts(board), ...(board.omitted ?? [])];
}

function controller(part: Part): ControllerBinding {
	const gpio = new Map<number, string>();
	for (const pad of definition(part.profile).pins) {
		const io = targets.get(part.profile).terminals.get(pad.role);
		if (io === undefined)
			continue;
		const pin = Number(pad.number);
		if (!part.nets[pin].startsWith('\0'))
			gpio.set(io, part.nets[pin]);
	}
	return { part, gpio, supply: processorSupply(definition(part.profile), targets.get(part.profile)) };
}

export function optionalModelPin(profile: { category: string; id: string }, role: string) {
	if (profile.category === 'mcu') {
		const target = targets.get(profile.id);
		return target.terminals.has(role) || !!target.optional?.includes(role);
	}
	if (profile.id === 'ti.ne555') return role === 'CONT' || role === 'DISCH';
	return profile.category === 'sensor' && sensorAdapter(profile.id).optional.has(role);
}

export function bind(symbol: SymbolInstance, component: Component, warnings: string[], explicit?: string): Part {
	const { props, pinInfoMap } = component;
	const { ref, pins } = symbol;
	if (!ref || props.Designator !== ref)
		throw new Error('位号与网表不一致');
	const profile = explicit === undefined ? resolve(props, warnings) : definition(explicit);
	const count = profile.pins.length;
	const model = profile.category === 'mcu'
		? targets.get(profile.id).label
		: profile.category === 'sensor'
			? sensorAdapter(profile.id).label
			: connectorNames.get(profile.id) ?? categoryNames.get(profile.category);
	if (!model)
		throw new Error('此类型尚未接入电路');
	const entries = Object.values(pinInfoMap);
	if (pins.length !== entries.length || pins.length > count || (explicit === undefined && pins.length !== count))
		throw new Error('引脚数与模型不符');
	const nets = ['']; // one-based model pins
	for (let i = 1; i <= count; i++) {
		const pin = entries.find(p => String(p.number) === String(i));
		const anchor = pins.find(p => p.number === String(i));
		const spec = profile.pins.find(p => p.number === String(i))!;
		if (explicit !== undefined && !pin && !anchor && optionalModelPin(profile, spec.role)) {
			nets.push(`\0${symbol.uid}.${i}`);
			continue;
		}
		if (!pin || !anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y))
			throw new Error(`缺引脚 ${i}`);
		const expected = spec.label;
		if (pin.name !== expected && profile.id !== 'generic.resistor')
			throw new Error(model === 'LED' ? '无法确定 LED 极性' : `模块脚 ${i} 应为 ${expected}`);
		if (profile.category === 'mcu' && ['RXD', 'TXD'].includes(expected) && pin.net)
			throw new Error(`${pin.name} 外部接线尚未建模`);
		if (typeof pin.net !== 'string')
			throw new Error(`缺少引脚网络 ${i}`);
		if (!pin.net && model !== 'SW' && !['mcu', 'sensor', 'connector', 'display'].includes(profile.category) && !optionalModelPin(profile, spec.role))
			warnings.push(`${ref}.${i} 未连接`);
		// Open pins are distinct nodes, never a shared empty-string net.
		nets.push(pin.net || `\0${symbol.uid}.${i}`);
	}
	// The solver joins 1/2 and 3/4 even with the contact open. A spare
	// pad on a wired terminal is not a disconnected branch.
	if (model === 'SW') {
		for (const n of [1, 3]) {
			if (nets[n].startsWith('\0') && nets[n + 1].startsWith('\0'))
				warnings.push(`${ref} 的 ${n}、${n + 1} 脚均未连接`);
		}
	}
	let ohms, farads, henries, beta;
	if (model === 'L') {
		const coil = deviceModel(profile.id, nets);
		coil.set('henries', inductance(props.Value));
		henries = coil.transact({ action: 'stamp' }).henries;
	}
	if (model === 'C') {
		const capacitor = deviceModel(profile.id, nets);
		capacitor.set('farads', capacitance(props.Value));
		farads = capacitor.transact({ action: 'stamp' }).farads;
	}
	if (model === 'NPN')
		beta = deviceModel(profile.id, nets).transact({ action: 'stamp' }).beta;
	if (model === 'R') {
		const resistor = deviceModel(profile.id, nets);
		resistor.set('ohms', resistance(props.Value || ''));
		ohms = resistor.transact({ action: 'stamp' }).ohms;
	}
	if (model === 'RAIL') nets.push('GND');
	const power = configurable(profile.id) ? powerSettings(profile.id, component.power) : undefined;
	return { ...symbol, model, profile: profile.id, ratingPins: ratingPins(profile), props, nets, ohms, farads, henries, beta, ...(power && { power }) };
}

export function convert(symbols: SymbolInstance[], components: Record<string, Component>, wires: Wire[], profiles: Record<string, string> = {}, allowAnalog = false): Board {
	const parts: Part[] = [];
	const warnings: string[] = [];
	const errors: string[] = [];
	const remaining = new Map(Object.entries(components));
	const ids = new Set<string>();
	const refs = new Set<string>();
	for (const symbol of symbols) {
		const { ref, uid, id } = symbol;
		const component = remaining.get(uid);
		remaining.delete(uid);
		try {
			if (!id || !uid || ids.has(id) || refs.has(ref) || !component)
				throw new Error('实例重复或网表缺项');
			ids.add(id);
			refs.add(ref);
			parts.push(bind(symbol, component, warnings, Object.hasOwn(profiles, uid) ? profiles[uid] : undefined));
		}
		catch (e) { errors.push(`${ref || uid} · ${(e as Error).message}`); }
	}
	for (const [uid, c] of remaining) errors.push(`${c.props.Designator || uid} 不在当前页，仅支持单页`);
	const of = (model: string) => parts.filter(p => p.model === model);
	const chips = parts.filter(p => definition(p.profile).category === 'mcu');
	const analog = allowAnalog && !chips.length && hasCircuit(parts);
	if (!chips.length && !analog)
		errors.push(allowAnalog ? '未找到可联算的电路。请接入电阻等电路元件，或绑定主控。' : '需要一颗或多颗已绑定的主控');
	if (errors.length)
		throw new Error(errors.join('\n'));
	const controllers = chips.map(controller);
	// Older page indexes need a physical anchor even with zero processors.
	const { part: mcu, gpio } = controllers[0] ?? { part: parts[0], gpio: new Map<number, string>() };
	return { parts, wires, ...(analog && { analog }), controllers, mcu, gpio, sensors: parts.filter(p => definition(p.profile).category === 'sensor'), leds: of('LED'), switches: of('SW'), resistors: of('R'), warnings };
}
