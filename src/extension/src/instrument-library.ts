import type { CatalogPart } from './lab-parts.ts';
import { labParts, legacyDisplayParts, monitorProperties } from './lab-parts.ts';
import { simulationFlags } from './simulation-symbol.ts';

// The icon and pin names describe a physical instrument. Only an output
// can add a source to the solver, and it must have a finite impedance.
export type InstrumentPin = { name: string; x: number; y: number } & (
	| { role: 'reference' | 'input' }
	| { role: 'output'; ohms: number }
);

// A component contains a real EasyEDA Pro symbol. The extension library
// only provides geometry and catalogue metadata, never pin voltages.
export interface LabInstrument {
	name: string;
	title: string;
	prefix: string;
	model: string;
	deviceId: string;
	symbolId: string;
	pins: InstrumentPin[];
	source: string;
	simulation?: (systemLibraryUuid: string) => Record<string, string>;
}

const category = '仪器仪表';
const title = 'EDA-Cosim';
const libraryTopic = 'cosim-instrument-library-v1';

export function instrumentProperties(spec: LabInstrument, system?: string) {
	return {
		...(system && spec.simulation ? spec.simulation(system) : {}),
		// Pro 4.1.128 otherwise creates a blank Value on extension devices.
		// Its simulation ERC runs before a SESSION_START can reach us.
		'Value': spec.name,
		'Cosim Instrument': spec.model,
		'Cosim Port': spec.name,
		'Cosim Library': '扩展库',
	};
}

const legalId = /^[a-f0-9]{32}$/;
export class InstrumentLibrary {
	private entries = new Map<string, LabInstrument>();
	private installed?: Promise<string | undefined>;
	private readonly rpcTopic?: string;

	constructor(rpcTopic?: string) {
		this.rpcTopic = rpcTopic;
	}

	register(spec: LabInstrument) {
		const pins = spec.pins;
		if (!spec.name?.trim() || !spec.model?.trim() || !spec.prefix?.trim() || !spec.source || !legalId.test(spec.symbolId) || !legalId.test(spec.deviceId)
			|| spec.deviceId === spec.symbolId || !pins.length
			|| pins.filter(p => p.role === 'reference').length !== 1 || pins.length < 2
			|| pins.some(p => !['reference', 'input', 'output'].includes(p.role)
				|| (p.role === 'output' && (!Number.isFinite(p.ohms) || p.ohms <= 0)))
			|| pins.some(p => !p.name || !Number.isFinite(p.x) || !Number.isFinite(p.y))
			|| new Set(pins.map(p => p.name)).size !== pins.length || new Set(pins.map(p => [p.x, p.y].join(','))).size !== pins.length) {
			throw new Error('仪器定义或端子无效');
		}
		for (const item of this.entries.values()) {
			if (item.name === spec.name || item.model === spec.model || [item.deviceId, item.symbolId].some(k => k === spec.deviceId || k === spec.symbolId))
				throw new Error('仪器型号或标识重复');
		}
		this.entries.set(spec.model, spec);
		return spec;
	}

	providers(system?: string) {
		const entries = (): CatalogPart[] => [
			...Array.from(this.entries.values(), spec => ({ ...spec, category, attributes: (uuid?: string) => instrumentProperties(spec, uuid) })),
			...labParts,
		];
		const symbol = (spec: CatalogPart) => ({
			uuid: spec.symbolId,
			name: spec.name,
			title: spec.name,
			classification: [spec.category],
			symbolType: 2 as ELIB_SymbolType,
			description: spec.title,
			data: new Blob([spec.source], { type: 'text/plain' }),
		});
		const device = (spec: CatalogPart) => ({
			uuid: spec.deviceId,
			name: spec.name,
			title: spec.title,
			classification: [spec.category],
			symbol: symbol(spec),
			description: spec.title,
			// The 4.1 placement dialog still copies this legacy field over
			// attributes.Value, even when the latter is nonempty.
			value: spec.name,
			// Pro 4.1.128 preserves '?' verbatim when creating from the provider.
			// Use the first valid number. Read back the actual ref after placement.
			attributes: { Designator: `${spec.prefix}1`, Name: spec.title, ...spec.attributes(system) },
		});
		function list<T>(props: ILIB_ExtendLibrarySearchProperty<{ symbolType?: ELIB_SymbolType }>, format: (spec: CatalogPart) => T) {
			const { query = {}, page = 1, pageSize = 20 } = props;
			const path = query.classification;
			const selected = Array.isArray(path) ? path[0] : path?.primaryClassificationName;
			// Match both “串口 MQTT” and “串口MQTT” in the placement dialog.
			const searchable = (value: string) => value.toLowerCase().replace(/\s+/gu, '');
			const keyword = query.wd && searchable(query.wd);
			const results = entries().filter(spec => (!selected || selected === spec.category) && (!query.symbolType || query.symbolType === 2)
				&& (!keyword || searchable([spec.name, spec.title, spec.prefix, spec.model, spec.category].join(' ')).includes(keyword))
				&& (!query.listByTitles?.length || query.listByTitles.includes(spec.name) || query.listByTitles.includes(spec.title)));
			const count = results.length;
			return { count, lists: results.slice((page - 1) * pageSize, page * pageSize).map(format), page, pageSize, totalPage: Math.ceil(count / pageSize) };
		}
		const common = {
			getClassificationTree: async () => [...new Set(entries().map(s => s.category))].map(name => ({ name })),
			getSupportedSymbolTypes: async () => [2 as ELIB_SymbolType],
		};
		const symbols: ILIB_ExtendLibrarySymbolFunctions = {
			...common,
			getList: async props => list(props, symbol),
			getDetail: async (uuid) => {
				const spec = entries().find(i => i.symbolId === uuid || i.name === uuid) ?? legacyDisplayParts.find(i => i.symbolId === uuid);
				return spec && symbol(spec);
			},
		};
		const devices: ILIB_ExtendLibraryDeviceFunctions = {
			...common,
			getList: async props => list(props, device),
			getSupportedPreviewTypes: async () => ['S' as ELIB_PreviewType],
			getDetail: async (uuid) => {
				const spec = entries().find(i => i.deviceId === uuid || i.name === uuid) ?? legacyDisplayParts.find(i => i.deviceId === uuid);
				return spec && device(spec);
			},
		};
		return { device: devices, symbol: symbols };
	}

	private async resolveLibrary(startup: boolean) {
		// Pro may create a fresh JS context for a menu callback. Ask the
		// extension's startup context for its live registration, never reuse
		// a saved UUID or another provider with a matching display name.
		if (!startup && this.rpcTopic && eda.sys_MessageBus?.rpcCall) {
			try {
				const uuid = await eda.sys_MessageBus.rpcCall(this.rpcTopic, undefined, 3000);
				if (typeof uuid === 'string' && uuid)
					return uuid;
			}
			catch { /* Builds without a startup owner can still place from the menu. */ }
		}
		const list = eda.lib_LibrariesList;
		if (!list?.registerExtendLibrary)
			return;
		const system = await list.getSystemLibraryUuid();
		if (!system)
			throw new Error('无法读取仿真模型所在的系统库');
		return list.registerExtendLibrary(title, this.providers(system));
	}

	install(startup = false) {
		this.installed ??= this.resolveLibrary(startup).then((uuid) => {
			if (!uuid)
				this.installed = undefined;
			return uuid;
		}).catch((error) => {
			this.installed = undefined;
			throw error;
		});
		return this.installed;
	}

	async place(spec: LabInstrument, x: number, y: number, ensure: () => Promise<void>) {
		if (this.entries.get(spec.model) !== spec)
			throw new Error('请先注册仪器');
		const libraryUuid = await this.install();
		if (!libraryUuid)
			throw new Error('当前编辑器未能注册 EDA-Cosim 仪器库');
		const api = eda.sch_PrimitiveComponent;
		await ensure();
		let placed = await api.create({ libraryUuid, uuid: spec.deviceId }, x, y, undefined, 0, false, ...simulationFlags);
		if (!placed) {
			// Some editors only accept the symbol provider. Keep the same
			// extension-owned artwork and verify the very same pins.
			await ensure();
			placed = await api.create({ libraryUuid, uuid: spec.symbolId, libraryType: '2' as ELIB_LibraryType.SYMBOL }, x, y, undefined, 0, false, ...simulationFlags);
		}
		if (!placed)
			throw new Error(`未能放置${spec.title}`);
		const id = placed.getState_PrimitiveId();
		try {
			const pins = await api.getAllPinsByPrimitiveId(id);
			if (pins?.length !== spec.pins.length || !spec.pins.every((p, i) =>
				pins.some(pin => String(pin.getState_PinNumber()) === String(i + 1) && pin.getState_PinName() === p.name))) {
				throw new Error(`${spec.title} 的端子与注册定义不符`);
			}
			return placed;
		}
		catch (error) {
			await ensure();
			if (!await api.delete([id]))
				throw new Error('无法清理未通过端子核验的新仪器');
			throw error;
		}
	}
}

export const lab = new InstrumentLibrary(libraryTopic);
let serving = false;
export async function activateInstrumentLibrary(status?: string) {
	if (status !== 'onStartupFinished')
		return;
	if (!serving && eda.sys_MessageBus?.rpcService) {
		try {
			eda.sys_MessageBus.rpcService(libraryTopic, () => lab.install(true));
			serving = true;
		}
		catch { /* Library registration remains available without private RPC. */ }
	}
	try {
		const uuid = await lab.install(true);
		if (!uuid)
			throw new Error('编辑器未返回仪器库标识');
		return uuid;
	}
	catch (error) {
		eda.sys_Message?.showToastMessage(`仪器库未注册，可从菜单重试 · ${error instanceof Error ? error.message : String(error)}`, undefined, 5);
	}
}

// EasyEDA Pro .esym units (10 mil). Left-side passive pins face right.
function instrumentPins(labels: string[]): InstrumentPin[] {
	return ['GND', ...labels].map((name, i) => ({
		name,
		x: -70,
		y: [-35, 30, 15, 0, -15][i],
		role: i === 0 ? 'reference' : 'input',
	}));
}

function instrumentSymbol(name: string, pins: InstrumentPin[], face: 'LOGIC' | 'SCOPE') {
	const analog = face === 'SCOPE';
	const rows: unknown[][] = [
		['DOCTYPE', 'SYMBOL', '1.1'],
		['HEAD', { originX: 0, originY: 0, version: '2', maxId: 100, symbolType: 2 }],
		['PART', `${name}.1`, { BBOX: [-50, 45, 55, -45] }],
		['LINESTYLE', 'st1', '#3697dc', 0, null, 1, null],
		['LINESTYLE', 'st2', '#22c094', 0, null, 1.4, null],
		['LINESTYLE', 'st3', '#72baff', 0, null, 1, null],
		['FONTSTYLE', 'st4', '#83c7ff', null, 7, 0, 0, 0, null, 2, 0, 0],
		['FONTSTYLE', 'st5', '#9ad9ff', null, 5, 0, 0, 0, null, 2, 2, 0],
		['FONTSTYLE', 'st6', '#61dcc1', null, 9, 1, 0, 0, null, 2, 0, 0],
		['RECT', 'e1', -50, 45, 55, -45, 4, 4, 0, 'st1', 0],
		['TEXT', 'e2', -12, 31, 0, face, 'st6', 0],
		['POLY', 'e3', analog
			? [-14, 0, -10, 6, -6, 11, -2, 14, 2, 15, 6, 14, 10, 11, 14, 6, 18, 0, 22, -6, 26, -11, 30, -14, 34, -15, 38, -14, 42, -11, 46, -6]
			: [-14, 6, -7, 6, -7, 18, 3, 18, 3, 6, 20, 6, 20, 18, 32, 18, 32, 6, 45, 6], false, 'st2', 0],
		['POLY', 'e4', analog ? [-14, 0, 46, 0] : [-14, -15, 3, -15, 3, -3, 20, -3, 20, -15, 45, -15], false, 'st3', 0],
		['TEXT', 'e5', -14, -32, 0, '4 CH', 'st4', 0],
		['POLY', 'e6', [-22, 39, -22, -39], false, 'st1', 0],
	];
	for (const [index, pin] of pins.entries()) {
		const n = 10 + index * 4;
		const id = `e${n}`;
		rows.push(
			['PIN', id, 1, 1, pin.x, pin.y, 20, 0, '#3697dc', 0, 0],
			['ATTR', `e${n + 1}`, id, 'NAME', pin.name, 0, 1, -46, pin.y, 0, 'st4', 0],
			['ATTR', `e${n + 2}`, id, 'NUMBER', String(index + 1), 0, 1, -54, pin.y + 4, 0, 'st5', 0],
			['ATTR', `e${n + 3}`, id, 'Pin Type', 'Passive', 0, 0, null, null, 0, 'st4', 0],
		);
	}
	return `${rows.map(r => JSON.stringify(r)).join('\n')}\n`;
}

const name = 'EDA-Cosim-LA4-v1';
const pins = instrumentPins(['D0', 'D1', 'D2', 'D3']);
export const logic = lab.register({
	name,
	title: '四通道逻辑分析仪',
	prefix: 'LA',
	model: 'LA1-v1',
	deviceId: 'f7e594d888cd41ef8ccc11efb2524604',
	symbolId: '505027cee1ff4ec9a6fa0b1456add266',
	pins,
	source: instrumentSymbol(name, pins, 'LOGIC'),
	simulation: monitorProperties,
});

const scopeName = 'EDA-Cosim-SC4-v1';
const scopePins = instrumentPins(['CH1', 'CH2', 'CH3', 'CH4']);
export const scope = lab.register({
	name: scopeName,
	title: '四通道示波器',
	prefix: 'SC',
	model: 'SC1-v1',
	deviceId: '9a8930642bdd4b6bb0bf7e48cf9b5046',
	symbolId: 'be0f9f012893473186e63280465df8e2',
	pins: scopePins,
	source: instrumentSymbol(scopeName, scopePins, 'SCOPE'),
	simulation: monitorProperties,
});
