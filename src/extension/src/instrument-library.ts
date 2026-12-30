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
const title = 'Prelude';
const libraryTopic = 'prelude-instrument-library-v1';

// Saved drawings use the former public name as a port identifier. Keep
// each alias tied to its original instrument, including during ERC repair.
const oldPorts = new Map([['LA1-v1', 'EDA-Cosim-LA4-v1'], ['SC1-v1', 'EDA-Cosim-SC4-v1']]);
export function isInstrumentPort(spec: LabInstrument, port: unknown): port is string {
	return typeof port === 'string' && (port === spec.name || port === oldPorts.get(spec.model));
}

// The SDK exposes description and device attributes, not a tags array.
// These are catalogue fields, independent of the electrical model and BOM.
const terms = new Map<string, [string, string, string]>([
	['LA1-v1', ['LA4', 'D0–D3 数字输入', '逻辑采集 协议解码 logic analyzer I²C SPI UART VCD']],
	['SC1-v1', ['SC4', 'CH1–CH4 模拟输入', '电压波形 周期 占空比 PWM oscilloscope CSV']],
	['ESP32-C3', ['ESP32-C3-WROOM-02-N4', 'GPIO I²C UART', 'MCU 固件主控 ESP-IDF']],
	['ESP32-S3', ['ESP32-S3', 'GPIO I²C UART', 'MCU 调试 ESP-IDF']],
	['STM32F103C8', ['STM32F103C8', 'GPIO I²C SPI 单线', 'MCU 示例模块 多总线固件']],
	['STM32F429IG', ['STM32F429IG', 'GPIO I²C SPI 单线 UART TX', 'MCU 示例模块 三总线与 OLED']],
	['信号发生器', ['FG', 'OUT 电压输出', '信号源 直流 脉冲 方波 signal generator']],
	['SHT31', ['SHT31-DIS-B2.5kS', 'I²C', '温湿度 sensor temperature humidity']],
	['BH1750', ['BH1750', 'I²C', '光照 照度 sensor light lux']],
	['BMP280', ['BMP280', 'I²C', '气压 温度 sensor pressure temperature']],
	['DHT11', ['DHT11', '单线 DATA', '温湿度 sensor temperature humidity']],
	['L3GD20', ['L3GD20', 'SPI', '角速度 三轴陀螺仪 sensor gyroscope']],
	['W25Q32JV', ['W25Q32JV', 'SPI', '外置存储 读写 擦除 NOR Flash']],
	['OLED 128×64', ['SSD1306', 'I²C', '图形显示 OLED 128x64 0x3C']],
	['LCD1602', ['LCD1602', 'I²C', '字符显示 HD44780 PCF8574 0x27']],
	['UART-COM', ['UART-COM', 'UART', 'PC 串口连接 serial COM']],
	['UART-MQTT', ['UART-MQTT', 'UART MQTT', '串口 MQTT 连接器 透传 JSON AT']],
]);

function normalize(text: string) {
	return text.normalize('NFKC').toLowerCase().replace(/×/gu, 'x').replace(/[\s·_-]+/gu, '');
}

function catalogueInfo(spec: CatalogPart) {
	const mcu = spec.category.startsWith('主控');
	const [model, port, purpose] = terms.get(spec.model) ?? terms.get(spec.name)
		?? [spec.name, mcu ? 'GPIO' : spec.category, mcu ? 'MCU 固件主控 ' + spec.category : spec.title];
	const label = spec.title.includes(spec.name) ? spec.title : `${spec.name} · ${spec.title}`;
	const name = label.startsWith(title + ' ') ? label : `${title} ${label}`;
	const tags = [title, 'Maplen', spec.category, model, purpose, port].join(' ');
	const aliases = [name, spec.name, spec.title];
	const former = oldPorts.get(spec.model);
	if (former) aliases.push(former);
	return {
		name, aliases,
		description: `${name} · ${port} · ${purpose}`,
		fields: { Name: name, 品牌: title, 器件型号: model, 用途: purpose, 接口类型: port, 标签: tags },
		search: normalize([...aliases, spec.prefix, spec.model, tags].join(' ')),
	};
}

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
		// Searching a large MCU catalogue must not render every native symbol.
		const cache = new WeakMap<CatalogPart, ReturnType<typeof catalogueInfo>>();
		const info = (spec: CatalogPart) => {
			let item = cache.get(spec);
			if (!item) {
				item = catalogueInfo(spec);
				cache.set(spec, item);
			}
			return item;
		};
		const attributes = (spec: CatalogPart): Record<string, string> => ({
			Designator: `${spec.prefix}1`, ...info(spec).fields, ...spec.attributes(system),
		});
		const symbol = (spec: CatalogPart) => ({
			uuid: spec.symbolId,
			name: info(spec).name,
			title: info(spec).name,
			classification: [spec.category],
			symbolType: 2 as ELIB_SymbolType,
			description: info(spec).description,
			get data() { return new Blob([spec.source], { type: 'text/plain' }); },
		});
		const device = (spec: CatalogPart) => ({
			uuid: spec.deviceId,
			name: info(spec).name,
			title: info(spec).name,
			classification: [spec.category],
			symbol: symbol(spec),
			description: info(spec).description,
			// Pro 4.1 copies this legacy field over attributes.Value.
			value: spec.name,
			attributes: attributes(spec),
		});
		function list<T>(props: ILIB_ExtendLibrarySearchProperty<{ symbolType?: ELIB_SymbolType; attributes?: Record<string, string> }>, format: (spec: CatalogPart) => T) {
			const { query = {}, page = 1, pageSize = 20 } = props;
			const path = query.classification;
			const selected = Array.isArray(path) ? path[0] : path?.primaryClassificationName;
			const words = (query.wd ?? '').split(/\s+/u).map(normalize).filter(Boolean);
			const fields = Object.entries(query.attributes ?? {}).filter(([, value]) => value.trim());
			const results = entries().filter((spec) => {
				if ((selected && selected !== spec.category) || (query.symbolType && query.symbolType !== 2)) return false;
				const item = info(spec);
				if (query.listByTitles?.length && !query.listByTitles.some(n => item.aliases.includes(n))) return false;
				if (!words.every(word => item.search.includes(word))) return false;
				if (!fields.length) return true;
				const attrs = attributes(spec);
				return fields.every(([key, value]) => Object.hasOwn(attrs, key) && normalize(attrs[key]).includes(normalize(value)));
			});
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
				const spec = entries().find(i => i.symbolId === uuid || info(i).aliases.includes(uuid)) ?? legacyDisplayParts.find(i => i.symbolId === uuid);
				return spec && symbol(spec);
			},
		};
		const devices: ILIB_ExtendLibraryDeviceFunctions = {
			...common,
			getList: async props => list(props, device),
			getSupportedPreviewTypes: async () => ['S' as ELIB_PreviewType],
			getDetail: async (uuid) => {
				const spec = entries().find(i => i.deviceId === uuid || info(i).aliases.includes(uuid)) ?? legacyDisplayParts.find(i => i.deviceId === uuid);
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
			throw new Error('当前编辑器未能注册 Prelude 仪器库');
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

const name = 'Prelude LA4 四通道逻辑分析仪';
const pins = instrumentPins(['D0', 'D1', 'D2', 'D3']);
export const logic = lab.register({
	name,
	title: name,
	prefix: 'LA',
	model: 'LA1-v1',
	deviceId: 'f7e594d888cd41ef8ccc11efb2524604',
	symbolId: '505027cee1ff4ec9a6fa0b1456add266',
	pins,
	source: instrumentSymbol(name, pins, 'LOGIC'),
	simulation: monitorProperties,
});

const scopeName = 'Prelude SC4 四通道示波器';
const scopePins = instrumentPins(['CH1', 'CH2', 'CH3', 'CH4']);
export const scope = lab.register({
	name: scopeName,
	title: scopeName,
	prefix: 'SC',
	model: 'SC1-v1',
	deviceId: '9a8930642bdd4b6bb0bf7e48cf9b5046',
	symbolId: 'be0f9f012893473186e63280465df8e2',
	pins: scopePins,
	source: instrumentSymbol(scopeName, scopePins, 'SCOPE'),
	simulation: monitorProperties,
});
