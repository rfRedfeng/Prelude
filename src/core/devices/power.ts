// Part numbers specify the pin order. Electrical constants are behavioural
// approximations, not guaranteed limits. See docs/manual/power.md.
function ldo(id: string, mpn: string, volts: number, dropout: number, limit: number, iq: number, maxVin: number, reverse = false) {
	return { id, mpn, volts, dropout, limit, iq, maxVin, input: reverse ? 3 : 1, output: reverse ? 2 : 3,
		ground: reverse ? 1 : 2, roles: reverse ? ['GND', 'OUT', 'IN'] : ['IN', 'GND', 'OUT'] };
}
export const regulators = [
	ldo('generic.ldo33', 'LDO-3V3', 3.3, 0.2, 0.15, 0, 24),
	ldo('ams.ams1117-33', 'AMS1117-3.3', 3.3, 1.1, 1.1, 0.005, 15, true),
	ldo('ams.ams1117-50', 'AMS1117-5.0', 5, 1.1, 1.1, 0.005, 15, true),
	ldo('ti.lm1117-33', 'LM1117-3.3', 3.3, 1.2, 0.8, 0.005, 15, true),
	ldo('ti.lm1117-50', 'LM1117-5.0', 5, 1.2, 0.8, 0.005, 15, true),
	ldo('st.l7805cv', 'L7805CV', 5, 2, 1, 0.008, 24),
];
export const regulatorSpec = (id: string) => regulators.find(r => r.id === id) ?? regulators[0];
export const powerModels = [
	{ id: 'prelude.usb-c', category: 'inlet', model: 'INLET', mpn: 'USB Type-C', roles: ['VBUS','GND'] },
	{ id: 'prelude.dc', category: 'inlet', model: 'INLET', mpn: 'DC IN', roles: ['VBUS','GND'] },
	{ id: 'prelude.rail', category: 'rail', model: 'RAIL', mpn: '外部供电网络', roles: ['NET'] },
	{ id: 'prelude.net', category: 'net', model: 'NET', mpn: '仅连接同名网络', roles: ['NET'] },
	{ id: 'prelude.load', category: 'eload', model: 'ELOAD', mpn: '电子负载', roles: ['P','GND'] },
	{ id: 'prelude.high-side', category: 'highside', model: 'HIGH', mpn: 'PWM 高侧驱动', roles: ['VIN','GND','PWM','SW'] },
];
export type Supply = { volts: number; limitMa: number; ohms: number; enabled: boolean; riseUs: number; rippleMv: number; trip: boolean; precision: boolean; allowReverse?: boolean };
export type Load = { mode: 'CC' | 'CR' | 'CP'; value: number; enabled: boolean };
export type Power = Supply | Load;
export const isSource = (p: {model:string}) => p.model === 'INLET' || p.model === 'RAIL';
export const adjustable = (p: {model:string}) => isSource(p) || p.model === 'ELOAD';
export const contacts = <T extends {model:string}>(board: {parts?: T[]; switches: T[]}) =>
	board.switches.concat((board.parts ?? []).filter(adjustable));
export const configurable = (id: string) => powerModels.some(m => m.id === id && adjustable(m));

export function powerSettings(profile: string, raw?: unknown): Power {
	if (!configurable(profile)) throw Error('该模型不支持供电或负载设置');
	if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) throw Error('电源参数格式无效');
	const item = (raw ?? {}) as Record<string, unknown>;
	const load = profile === 'prelude.load';
	const valid = load ? ['mode','value','enabled'] : ['volts','limitMa','ohms','enabled','riseUs','rippleMv','trip','precision','allowReverse'];
	for (const key of Object.keys(item)) if (!valid.includes(key)) throw Error('未知电源参数 ' + key);
	function num(k: string, fallback: number, min: number, max: number) {
		const v = Object.hasOwn(item, k) ? item[k] : fallback;
		if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
			throw Error(k + ' 需要在 ' + min + '～' + max + ' 范围内');
		return v;
	}
	function flag(k: string) {
		if (!Object.hasOwn(item, k)) return false;
		const v = item[k];
		if (typeof v !== 'boolean') throw Error(k + ' 需要布尔值');
		return v;
	}
	const enabled = flag('enabled');
	if (load) {
		const mode = item.mode === undefined ? 'CC' : item.mode;
		if (mode !== 'CC' && mode !== 'CP' && mode !== 'CR') throw Error('请选择恒流、恒功率或恒阻');
		const value = mode === 'CC' ? num('value', 100, 0, 5000) : mode === 'CR' ? num('value', 100, 0.1, 1e8) : num('value', 0.5, 0, 100);
		return { enabled, mode, value };
	}
	const volts = num('volts', 5, 0.1, 24);
	if (profile === 'prelude.usb-c' && ![5, 9, 15, 20].includes(volts)) throw Error('USB-C 支持 5 V 或假定已协商的 9、15、20 V');
	return { volts, limitMa: num('limitMa', 500, 1, 5000), ohms: num('ohms', 0.1, 0.001, 100),
		enabled, riseUs: num('riseUs', 0, 0, 1e6), rippleMv: num('rippleMv', 0, 0, Math.min(1000, volts * 500)), trip: flag('trip'), precision: flag('precision'), ...(flag('allowReverse') && { allowReverse: true }) };
}

// A deliberately bound input or chip output owns this rail even while off.
// Old drawings without such a binding retain their fixed 3V3/5V rails.
export function ownedRails(parts: readonly { model: string; profile: string; nets: string[] }[]) {
	const names = new Set<string>();
	for (const p of parts) {
		if (p.model === 'NET' || isSource(p)) names.add(p.nets[1]);
		if (p.model === 'LDO' && p.profile) names.add(p.nets[regulatorSpec(p.profile).output]);
	}
	return names;
}
