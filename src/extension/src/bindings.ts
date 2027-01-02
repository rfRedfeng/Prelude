import { rating, ratingPins, reversePath, reverseRating } from '../../core/devices/ratings.ts';
import { configureFlags } from './power-flags.ts';
import { configurable, powerSettings, type Power } from '../../core/devices/power.ts';
import { describeProcessor } from '../../kernel/sdk.ts';
import { catalogueBinding } from './catalogue.ts';
import type { Board, Component, SymbolInstance, Wire } from './board.ts';
import { bind, convert, optionalModelPin } from './board.ts';
import { targets } from './firmware.ts';
import { definition, registry, resolve } from './registry.ts';

export interface RawPage {
	partial?: boolean;
	symbols: SymbolInstance[];
	components: Record<string, Component>;
	wires: Wire[];
}

export interface Choice {
	disabled?: boolean;
	maxVolts?: number;
	maxReverseMa?: number;
	power?: Power;
	profile: string;
	/** Logical model number -> actual pin number, never an array index. */
	pins: Record<string, string>;
}

export type Choices = Record<string, Choice>;

type Pin = Component['pinInfoMap'][string];
const ignored = '仅保留原图，按开路处理，不参与求解';

export interface BindingRow {
	uid: string;
	ref: string;
	mpn: string;
	footprint: string;
	reason: string;
	pins: Pin[];
	choice?: Choice;
	suggestion?: string;
	rail?: { net: string; volts?: number; owner?: string; fixed: boolean };
	origin: 'auto' | 'manual' | 'template' | 'unbound';
	templateKey: string;
}

function templateKey(props: Component['props'], pins: Pin[]) {
	const stable = (s?: string) => s && !/^(?:null|undefined|0+|-)$/i.test(s.trim()) ? s.trim() : '';
	const device = stable(props.Device);
	const symbol = stable(props.Symbol);
	if ((!device && !symbol) || !pins.length)
		return '';
	// No instance IDs, location, designator, value, wiring or firmware.
	const signature = pins.map(p => [p.number, p.name]).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
	return JSON.stringify([1, device, symbol, props['Supplier Part'], props['Manufacturer Part'], props.Manufacturer, props.FootprintName, signature]);
}

function originalPins(component: Component) {
	return Object.values(component?.pinInfoMap ?? {}).map(p => ({ ...p, number: String(p.number ?? '') }));
}

function checkSource(symbol: SymbolInstance, component: Component, pins: Pin[]) {
	if (!symbol.id || !symbol.uid || !symbol.ref || component?.props.Designator !== symbol.ref)
		throw new Error('请核对器件实例、位号与网表');
	const numbers = new Set(pins.map(p => p.number));
	const anchors = new Set(symbol.pins.map(p => String(p.number)));
	if (numbers.size !== pins.length || anchors.size !== symbol.pins.length || anchors.size !== numbers.size
		|| pins.some(p => !p.number.trim() || !anchors.has(p.number) || typeof p.net !== 'string' || typeof p.name !== 'string')
		|| symbol.pins.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
		throw new Error('原图引脚编号重复、缺少锚点或与网表不符');
	}
}

// Use the published netlist, never a library search term or a page title.
// An unknown part number requires independent evidence from the footprint
// and unit. An unmarked two-terminal schematic symbol needs only ref + value.
function ordinaryPassive(component: Component): Choice | undefined {
	const { props } = component;
	const kind = /^([RCL])\d+$/i.exec(props.Designator)?.[1].toUpperCase();
	if (!kind || !props.Value) return;
	const profile = resolve(props, []);
	if (!['resistor', 'capacitor', 'inductor'].includes(profile.category))
		return;
	const pins = originalPins(component);
	const generic = profile.id.startsWith('generic.') && props['Manufacturer Part']?.trim() !== profile.match.mpn;
	const packaged = props['Manufacturer Part']?.trim() || props['Supplier Part']?.trim();
	const footprint = props.FootprintName?.trim().toUpperCase();
	const expected = kind === 'R' ? /(?:Ω|ohms?|[kMR]\d*)$/i : kind === 'C' ? /f$/i : /h$/i;
	const packageKind = /^([RCL])[-_]?\d{3,5}(?:$|[-_])/.exec(footprint ?? '')?.[1];
	if (generic && ((footprint && packageKind !== kind)
		|| (packaged && (!footprint || !expected.test(String(props.Value).trim())))))
		throw Error('仅按位号无法确认无源器件的封装与量纲，请确认型号及引脚');
	if (pins.length !== 2 || !['1', '2'].every(n => pins.some(p => p.number === n && (!p.name.trim() || p.name.trim() === n)))) {
		if (generic) throw Error('仅按位号无法确认双端无源器件引脚，请手动映射');
		return;
	}
	return { profile: profile.id, pins: { 1: '1', 2: '2' } };
}

function automatic(symbol: SymbolInstance, component: Component): Choice {
	if (component.props.PreludeNetFlag === '1') return { profile: 'ignore', pins: {} };
	const catalogue = catalogueBinding(component);
	if (catalogue)
		return catalogue;
	const passive = ordinaryPassive(component);
	if (passive) {
		const item = mapped(symbol, component, originalPins(component), passive);
		bind(item.symbol, item.component, [], passive.profile);
		return passive;
	}
	const part = bind(symbol, component, []);
	const spec = definition(part.profile);
	if (configurable(spec.id) || spec.category === 'regulator' && spec.id !== 'generic.ldo33')
		throw Error('请确认电源模型与实际端子，未自动启用');
	const props = component.props;
	if (spec.match.mpn !== props['Manufacturer Part']?.trim()
		&& (!spec.match.lcsc || spec.match.lcsc !== props['Supplier Part']?.trim())) {
		throw new Error('仅按位号与数值推断，请确认型号及引脚');
	}
	const pins = Object.values(component.pinInfoMap);
	if (spec.pins.some(p => !pins.some(q => String(q.number) === p.number && q.name === p.label)))
		throw new Error('原图脚名与模型不符，请手动映射');
	return { profile: part.profile, pins: Object.fromEntries(spec.pins.map(p => [p.number, p.number])) };
}

// Keep all original catalogue fields. The explicit profile is the binding,
// not a fabricated manufacturer, footprint or supplier part number.
function mapped(symbol: SymbolInstance, component: Component, pins: Pin[], choice: Choice) {
	if (!choice?.profile || typeof choice.pins !== 'object' || !choice.pins || Array.isArray(choice.pins))
		throw new Error('模型选择或引脚映射无效');
	const spec = definition(choice.profile);
	rating(choice.maxVolts, ratingPins(spec));
	reverseRating(choice.maxReverseMa, spec.category);
	if (component.props.PreludeNetFlag && (choice.disabled || !pins[0]?.net || component.props.PreludeFixed))
		throw Error('请先核对电源符号的网络名与已有固定电源');
	if (component.props.PreludeNetFlag === '1' && !['net','rail'].includes(spec.category))
		throw Error('电源符号只能选择供电网络或仅连接同名网络');
	if (!configurable(choice.profile) && choice.power !== undefined) throw Error('模型与电源参数不匹配');
	const power = configurable(choice.profile) ? powerSettings(choice.profile, choice.power) : undefined;
	const logical = Object.keys(choice.pins);
	if (logical.some(n => !spec.pins.some(p => p.number === n)))
		throw new Error('映射含未知模型脚');
	const physical: Record<string, string> = {};
	const used = new Set<string>();
	const anchors: SymbolInstance['pins'] = [];
	const pinInfoMap: Component['pinInfoMap'] = {};
	for (const { number, label, role } of spec.pins) {
		const actual = choice.pins[number];
		if (actual === '' || actual === undefined) {
			if (!optionalModelPin(spec, role))
				throw new Error(`缺少必需引脚 ${number} ${label}`);
			continue;
		}
		const pin = pins.find(p => p.number === actual);
		const anchor = symbol.pins.find(p => String(p.number) === actual);
		if (!pin || !anchor)
			throw new Error(`原图不存在引脚 ${actual}`);
		if (used.has(actual))
			throw new Error(`引脚 ${actual} 重复映射`);
		used.add(actual);
		physical[number] = actual;
		anchors.push({ number, x: anchor.x, y: anchor.y });
		pinInfoMap[number] = { number, name: label, net: pin.net };
	}
	const omitted = pins.filter(p => p.net && !used.has(p.number));
	if (spec.category === 'inlet') {
		if (!pinInfoMap['1'].net || !pinInfoMap['2'].net) throw Error('请明确指定已接线的 VBUS 与 GND');
		for (const pin of omitted) {
			if (/^VBUS\d*$/i.test(pin.name) && pin.net !== pinInfoMap['1'].net) throw Error('多个 VBUS 脚不在同一网络');
			if (/^GND\d*$/i.test(pin.name) && pin.net !== pinInfoMap['2'].net) throw Error('多个 GND 脚不在同一网络');
		}
	}
	else if (omitted.length && !(spec.category === 'regulator' && omitted.every(p => p.net === pinInfoMap[spec.pins.find(pin => pin.role === 'OUT')!.number].net && /^(?:TAB|OUT|VOUT|EP)$/i.test(p.name))))
		throw new Error(`已接线引脚未映射 · ${omitted.map(p => `${p.number} ${p.name} (${p.net})`).join('、')}`);
	return {
		symbol: { ...symbol, pins: anchors, physical },
		component: { props: component.props, pinInfoMap, power },
	};
}

// A catalogue match is a proposal only. A virtual module can model a
// breakout with a different pin order but must not silently replace an IC.
function suggestedProfile(props: Component['props']) {
	const normalize = (s?: string) => s?.trim().toUpperCase();
	const name = normalize(props['Manufacturer Part']) || normalize(props.Value);
	const supplier = normalize(props['Supplier Part']);
	if (!name && !supplier)
		return;
	const candidates = registry.entries('device').filter(([, { match }]) => {
		const mpn = normalize(match.mpn)!;
		const lcsc = normalize(match.lcsc);
		if (lcsc && supplier && lcsc !== supplier)
			return false;
		return !!(lcsc && lcsc === supplier && (!props['Manufacturer Part'] || name === mpn))
			|| !!name && (mpn === name || (match.footprint === 'virtual' && mpn.startsWith(name + ' ')));
	});
	if (candidates.length === 1)
		return candidates[0][0];
	if (/^NE555(?:P|D|DR)?$/i.test(name ?? '')) return 'ti.ne555';
	if (/^L\d+$/i.test(props.Designator)) return 'generic.inductor';
	if (/^C\d+$/i.test(props.Designator)) return 'generic.capacitor';
	if (/^R\d+$/i.test(props.Designator)) return 'generic.resistor';
}

function inspect(symbol: SymbolInstance, component: Component, manual: Choices, templates: Choices): BindingRow {
	const { uid, ref } = symbol;
	const props = component?.props ?? {};
	const pins = originalPins(component);
	const row: BindingRow = {
		uid,
		ref,
		pins,
		mpn: props['Manufacturer Part'] || props['Supplier Part'] || '',
		footprint: props.FootprintName || '',
		origin: 'unbound',
		reason: '',
		templateKey: '',
	};
	try {
		checkSource(symbol, component, pins);
		row.templateKey = templateKey(props, pins);
		const direct = Object.hasOwn(manual, uid);
		if (!direct && !(row.templateKey && Object.hasOwn(templates, row.templateKey))) {
			try {
				row.choice = automatic(symbol, component);
			}
			catch (error) {
				row.suggestion = suggestedProfile(props);
				throw error;
			}
			row.origin = 'auto';
			row.reason = /^generic\.(resistor|capacitor|inductor)$/.test(row.choice.profile)
				? '依据位号、标称值和双端引脚，采用理想无源模型'
				: '料号或型号与注册模型一致，已核对物理脚号、名称和未使用脚';
			return row;
		}
		const choice = direct ? manual[uid] : templates[row.templateKey];
		row.choice = choice;
		if (choice?.profile === 'ignore') {
			row.reason = props.PreludeNetFlag === '1' ? '沿用当前原理图供电设置' : ignored;
		}
		else {
			const item = mapped(symbol, component, pins, choice);
			bind(item.symbol, item.component, [], choice.profile);
		}
		row.origin = direct ? 'manual' : 'template';
		row.reason ||= direct ? '按此实例确认的模型及脚号映射' : '沿用同一器件、封装与引脚定义的已保存映射';
	}
	catch (error) {
		row.reason = (error as Error).message;
	}
	return row;
}

export function bindingState(raw: RawPage, manual: Choices = {}, templates: Choices = {}) {
	const rows = raw.symbols.map(s => inspect(s, raw.components[s.uid], manual, templates));
	for (const row of rows) {
		// Only unsupported automatic models can default open. Do not mask
		// contradictory catalogue entries, pin errors or corrupt saved choices.
		if (raw.partial && row.origin === 'unbound' && !row.choice && /^(缺模型|仅按位号|请确认电源模型)/.test(row.reason)) {
			row.origin = 'auto';
			row.choice = { profile: 'ignore', pins: {} };
			row.reason += ' · ' + ignored;
		}
	}
	configureFlags(raw, rows);
	return { rows, models: bindingModels() };
}

export function bindingModels() {
	return registry.entries('device').map(([id, spec]) => ({
		id,
		label: id === 'generic.resistor' ? '通用电阻' : id === 'generic.capacitor' ? '通用电容' : id === 'generic.inductor' ? '通用电感' : id === 'generic.diode' ? '硅二极管 · 续流' : spec.match.mpn,
		category: spec.category,
		ratingPins: ratingPins(spec),
		reversePath: reversePath(spec.category),
		...(spec.category === 'mcu'
			? {
					...describeProcessor(spec, targets.get(id)),
					terminalNames: Object.fromEntries([...targets.get(id).terminals].map(([name, io]) => [io, name])),
					virtual: spec.match.footprint === 'virtual',
				}
			: {}),
		pins: spec.pins.map(p => ({ ...p, optional: optionalModelPin(spec, p.role) })),
	}));
}

export function compileBindings(raw: RawPage, choices: Choices = {}, allowAnalog = false): Board {
	const symbols: SymbolInstance[] = [];
	const components: Record<string, Component> = Object.create(null);
	const profiles: Record<string, string> = Object.create(null);
	const warnings: string[] = [];
	const remaining = new Set(Object.keys(raw.components));
	const suspended: Board['parts'] = [];
	if (Object.keys(choices).some(uid => !remaining.has(uid)))
		throw new Error('绑定的器件已不在当前网表，请重新核对');
	const ids = new Set<string>();
	const refs = new Set<string>();
	for (const symbol of raw.symbols) {
		const { uid, id, ref } = symbol;
		if (!remaining.delete(uid) || ids.has(id) || refs.has(ref))
			throw new Error(`${ref} 实例重复或网表缺项`);
		ids.add(id);
		refs.add(ref);
		const original = raw.components[uid];
		try {
			const pins = originalPins(original);
			checkSource(symbol, original, pins);
			const choice = Object.hasOwn(choices, uid) ? choices[uid] : automatic(symbol, original);
			if (choice?.profile === 'ignore') {
				if (original.props.PreludeNetFlag !== '1') warnings.push(`${ref} · ${ignored}`);
				continue;
			}
			const item = mapped(symbol, original, pins, choice);
			if (choice.disabled) {
				if (!raw.partial) throw Error('请在普通原理图设置参与范围');
				const part = bind(item.symbol, item.component, [], choice.profile);
				if (definition(part.profile).category === 'mcu') suspended.push(part);
				warnings.push(ref + ' · 已停用，' + ignored);
				continue;
			}
			if (definition(choice.profile).category === 'inlet' && pins.length > 2)
				warnings.push(ref + ' · 仅模拟 VBUS 与 GND，其他端子在连接器内部按开路处理，未执行 USB 协商');
			symbols.push(item.symbol);
			components[uid] = item.component;
			profiles[uid] = choice.profile;
		}
		catch (error) {
			throw new Error(`${ref} · ${(error as Error).message}`);
		}
	}
	if (remaining.size)
		throw new Error('网表包含不在当前页的器件，仅支持单页');
	const board = convert(symbols, components, raw.wires, profiles, allowAnalog);
	for (const part of board.parts) {
		const choice = choices[part.uid];
		if (choice?.maxVolts !== undefined) part.maxVolts = choice.maxVolts;
		if (choice?.maxReverseMa !== undefined) part.maxReverseMa = choice.maxReverseMa;
	}
	if (suspended.length) board.suspended = suspended;
	board.omitted = raw.symbols.filter(p => (choices[p.uid]?.disabled || choices[p.uid]?.profile === 'ignore') && raw.components[p.uid].props.PreludeNetFlag !== '1')
		.map(p => ({ ...p, model: 'OPEN', profile: '', nets: [], props: raw.components[p.uid].props }));
	board.warnings.push(...warnings);
	return board;
}
