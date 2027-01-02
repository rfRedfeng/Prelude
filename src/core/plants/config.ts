export type PlantKind = 'firstOrder' | 'thermal' | 'motor' | 'led';
export type ControlMode = 'firmware' | 'hysteresis' | 'pi' | 'pid';

// Public units: seconds in the control law, µs on the simulation clock.
export const plantRanges = {
	target: [-1e6, 1e6], kp: [0, 1000], ki: [0, 1000], kd: [0, 1000], band: [0.000001, 10000],
	gain: [-1e6, 1e6], offset: [-1e6, 1e6], tauS: [1e-6, 1e6],
	supplyV: [0.1, 48], ambientC: [-100, 200], heaterW: [0, 10000],
	lossWPerC: [0.001, 1000], capacityJPerC: [0.001, 100000],
	loadNm: [0, 10], resistanceOhm: [0.1, 1000000], forwardV: [0, 48],
} as const;
export const targetRanges = { firstOrder: plantRanges.target, thermal: [-100, 300], motor: [0, 100000], led: [0, 1000] } as const;
export const plantProfiles: { kind: PlantKind; title: string; fields: (keyof typeof plantRanges)[] }[] = [
	{ kind: 'firstOrder', title: '通用一阶', fields: ['gain', 'offset', 'tauS'] },
	{ kind: 'thermal', title: '温控', fields: ['ambientC', 'heaterW', 'lossWPerC', 'capacityJPerC'] },
	{ kind: 'motor', title: '直流电机', fields: ['loadNm', 'resistanceOhm'] },
	{ kind: 'led', title: 'LED', fields: ['forwardV', 'resistanceOhm'] },
];
// Units are labels in both HTML and spreadsheet exports. Use the same
// character set as the MCP contract, including common engineering symbols.
const unitPattern = /^[A-Za-z0-9一-鿿°%µμΩ℃][A-Za-z0-9一-鿿°%µμΩ℃·²³^/-]{0,15}$/u;
export type PlantConfig = {
	kind: PlantKind;
	unit?: string;
	mode?: ControlMode;
	stall?: boolean;
} & Partial<Record<keyof typeof plantRanges, number>>;
export type Settings = Required<PlantConfig>;

export function plantDefaults(kind: PlantKind): Settings {
	if (!Object.hasOwn(targetRanges, kind)) throw Error('请从已登记的实验对象中选择模型');
	const common = {
		kind, mode: 'firmware' as const, supplyV: 3.3, ambientC: 25, heaterW: 20, lossWPerC: 0.5,
		capacityJPerC: 1, loadNm: 0, stall: false, forwardV: 1.8, gain: 1, offset: 0, tauS: 1,
	};
	switch (kind) {
		case 'firstOrder': return { ...common, unit: 'pu', target: 0.5, kp: 1, ki: 1, kd: 0.01, band: 0.01, resistanceOhm: 150 };
		case 'thermal': return { ...common, unit: '°C', target: 40, kp: 0.06, ki: 0.05, kd: 0.001, band: 1, resistanceOhm: 150 };
		case 'motor': return { ...common, unit: 'rpm', target: 1200, kp: 0.0006, ki: 0.008, kd: 0.00001, band: 50, resistanceOhm: 4 };
		case 'led': return { ...common, unit: 'mA', target: 5, kp: 0.07, ki: 6, kd: 0.0002, band: 0.25, resistanceOhm: 150 };
	}
}

export function resolveConfig(input: PlantConfig): Settings {
	if (!input || typeof input.kind !== 'string' || Array.isArray(input)) throw Error('实验对象无效');
	const defaults = plantDefaults(input.kind);
	const cfg = { ...defaults, ...input };
	for (const key of Object.keys(input)) {
		if (!Object.hasOwn(plantRanges, key) && !['kind', 'mode', 'stall', 'unit'].includes(key))
			throw Error('未知实验参数 ' + key);
	}
	if (typeof cfg.unit !== 'string' || !unitPattern.test(cfg.unit))
		throw Error('单位请用 1～16 个字母、汉字、数字或常用单位符号，不含空白，如 kPa 或 m/s²');
	if (cfg.kind !== 'firstOrder' && cfg.unit !== defaults.unit)
		throw Error('该模型的单位固定为 ' + defaults.unit);
	if (!['firmware', 'hysteresis', 'pi', 'pid'].includes(cfg.mode) || typeof cfg.stall !== 'boolean')
		throw Error('控制方式或堵转设置无效');
	for (const field of Object.keys(plantRanges) as (keyof typeof plantRanges)[]) {
		const [lo, hi] = field === 'target' ? targetRanges[cfg.kind] : plantRanges[field];
		if (!Number.isFinite(cfg[field]) || cfg[field] < lo || cfg[field] > hi)
			throw Error(field + ' 应在 ' + lo + '～' + hi + ' 之间');
	}
	return cfg;
}
