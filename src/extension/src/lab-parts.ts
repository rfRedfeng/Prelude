import './processor-packages.ts';
import { powerModels, regulators } from '../../core/devices/power.ts';
import { moduleId } from '../../kernel/stm32f4/index.ts';
import type { Definition } from './registry.ts';
import { i2cSensors, pinSensors, storageModules } from '../../core/devices/catalogue.ts';
import { generatorProfile } from '../../core/devices/signal-generator.ts';
import { oled, lcd } from '../../core/devices/displays.ts';
import sensor from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };
import { compactDisplaySize, displayGeometry, glassY, legacyDisplaySize, pinLength, pinPitch } from './display-layout.ts';
import { comProfile, definition, mqttProfile, registry } from './registry.ts';
import { c3Module, pinEngines, s3Adapter } from './signals/esp-profiles.ts';
import { targets } from './firmware.ts';

export const labKey = 'Cosim Device';
export const labVersion = 'Cosim Device Version';

export interface CatalogPart {
	name: string;
	title: string;
	prefix: string;
	model: string;
	deviceId: string;
	symbolId: string;
	source: string;
	category: string;
	attributes: (system?: string) => Record<string, string>;
}

interface SymbolSpec {
	model: string;
	deviceId: string;
	symbolId: string;
	name: string;
	title: string;
	prefix: string;
	category: string;
	width: number;
	height: number;
	left: number[];
	right: number[];
	pitch?: number;
	compact?: boolean;
	glass?: { width: number; height: number; color: string };
}

function nativeSymbol(spec: SymbolSpec, def: Definition) {
	const { width: w, height: h } = spec;
	const insideRight = !spec.glass && ['sensor', 'storage', 'mcu', 'timer', 'regulator', 'buck', 'boost', 'opamp', 'switch'].includes(def.category);
	// Use a left-aligned column inside the body. Some clients render a
	// right-side NAME with a left anchor even when the font is right-aligned.
	const rightInset = Math.max(0, ...def.pins.filter(pin => spec.right.includes(Number(pin.number)))
		.map(pin => pin.label.length * 5)) + 7;
	const rows: unknown[][] = [
		['DOCTYPE', 'SYMBOL', '1.1'],
		['HEAD', { originX: 0, originY: 0, version: '2', maxId: Math.max(150, ...def.pins.map(p => 14 + Number(p.number) * 4)), symbolType: 2 }],
		['PART', `${spec.name}.1`, { BBOX: [-w, h, w, -h] }],
		['LINESTYLE', 'outline', '#409de0', 0, null, 1, null],
		['FONTSTYLE', 'caption', '#5fdcbe', null, 8, 1, 0, 0, null, 2, 1, 0],
		['FONTSTYLE', 'pinL', '#82caff', null, 7, 0, 0, 0, null, 2, 0, 0],
		['FONTSTYLE', 'pinR', '#82caff', null, 7, 0, 0, 0, null, 2, 2, 0],
		['FONTSTYLE', 'num', '#9ad9ff', null, 5, 0, 0, 0, null, 2, 1, 0],
		['RECT', 'e1', -w, h, w, -h, 4, 4, 0, 'outline', 0],
		['TEXT', 'e2', 0, h - 11, 0, spec.name, 'caption', 0],
		['POLY', 'e3', [-w, h - 20, w, h - 20], false, 'outline', 0],
	];
	const passive = ['capacitor', 'inductor', 'diode'].includes(def.category);
	if (passive) {
		rows.splice(-3);
		const paths = def.category === 'capacitor' ? [[-w, 0, -3, 0], [-3, 10, -3, -10], [3, 10, 3, -10], [3, 0, w, 0]]
			: def.category === 'diode' ? [[-w, 0, -6, 0], [-6, 9, -6, -9], [-6, 0, 6, 9, 6, -9, -6, 0], [6, 0, w, 0]]
				: [Array.from({ length: 33 }, (_, i) => [-w + w * i / 16, 8 * Math.abs(Math.sin(Math.PI * i / 8))]).flat()];
		for (const [index, points] of paths.entries()) rows.push(['POLY', 'e' + (index + 1), points, false, 'outline', 0]);
	}
	if (def.category === 'switch') {
		// Two permanently joined pin pairs with a normally-open contact.
		rows.splice(-3);
		rows.push(
			['POLY', 'e1', [-w, 0, -12, 0, -12, 20, -w, 20], false, 'outline', 0],
			['POLY', 'e2', [w, 0, 12, 0, 12, 20, w, 20], false, 'outline', 0],
			['POLY', 'e3', [-12, 20, 8, 32], false, 'outline', 0],
		);
	}
	if (spec.glass) {
		const { width, height, color } = spec.glass;
		const a = width / 2 + 2, b = height / 2 + 2;
		rows.push(
			['LINESTYLE', 'bezel', '#486479', 0, null, 1, null],
			['LINESTYLE', 'glass', color, 0, null, 1, null],
			['RECT', 'e4', -a - 2, glassY + b + 2, a + 2, glassY - b - 2, 3, 3, 0, 'bezel', 0],
			['RECT', 'e5', -a, glassY + b, a, glassY - b, 1, 1, 0, 'glass', 0],
		);
	}
	const visible = new Set([...spec.left, ...spec.right]);
	const pins = def.pins.filter(pin => !spec.compact || visible.has(Number(pin.number))).map(({ number, label }) => {
		const right = spec.right.includes(+number);
		const i = (right ? spec.right : spec.left).indexOf(+number);
		const sign = right ? 1 : -1;
		const x = sign * (w + pinLength);
		const y = passive ? 0 : spec.glass ? glassY + (0.5 - i) * pinPitch : h - 30 - (spec.pitch ?? 20) * i;
		if (i === -1 || y <= -h)
			throw new Error(`${spec.name} 缺少端子 ${label}`);
		const n = 10 + Number(number) * 4;
		const id = `e${n}`;
		const labelX = right && insideRight ? w - rightInset : sign * (w - 5);
		const labelStyle = right && !insideRight ? 'pinR' : 'pinL';
		const numberY = y + (right && insideRight ? 7 : 5);
		rows.push(
			['PIN', id, 1, 1, x, y, pinLength, right ? 180 : 0, '#409de0', 0, 0],
			['ATTR', `e${n + 1}`, id, 'NAME', label, 0, passive || def.category === 'switch' ? 0 : 1, labelX, y, 0, labelStyle, 0],
			['ATTR', `e${n + 2}`, id, 'NUMBER', number, 0, 1, sign * (w + 10), numberY, 0, 'num', 0],
			['ATTR', `e${n + 3}`, id, 'Pin Type', 'Passive', 0, 0, null, null, 0, 'pinL', 0],
		);
		return { name: label, number, x, y };
	});
	return { pins, source: `${rows.map(r => JSON.stringify(r)).join('\n')}\n` };
}

function part(spec: SymbolSpec) {
	const def = definition(spec.model);
	// The debug catalogue can contain hundreds of virtual profiles. Only
	// materialise the symbol when the SDK requests a preview or a placement.
	let symbol: ReturnType<typeof nativeSymbol> | undefined;
	const render = () => symbol ??= nativeSymbol(spec, def);
	return {
		...spec,
		get pins() { return render().pins; },
		get source() { return render().source; },
		attributes: (): Record<string, string> => ({
			'Value': def.category === 'capacitor' ? '100nF' : def.category === 'inductor' ? '10mH' : spec.name,
			[labKey]: spec.model,
			[labVersion]: String(def.version),
			'Cosim Library': '扩展库',
		}),
	} satisfies CatalogPart & { pins: unknown[] };
}

export const labC3 = part({
	name: 'ESP32-C3',
	title: `${c3Module.match.mpn} · 19 针完整模组 · GPIO / I²C0 / SPI2 DMA / UART1 DMA · ${c3Module.match.lcsc}`,
	category: '主控 · 完整封装',
	prefix: 'U',
	model: c3Module.id,
	width: 55,
	height: 110,
	deviceId: '4d873aa501c443a8a61b71ba258a1dd4',
	symbolId: '656050bf96a94256b07bd5f5c8b628f8',
	left: [1, 2, 18, 17, 16, 15, 12, 11, 9, 19],
	right: [3, 4, 7, 5, 8, 10, 13, 14, 6],
});
export const labSht = part({
	name: 'SHT31',
	title: `${sensor.match.mpn} · I²C 温湿度 · DFN-8 含 EP · ${sensor.match.lcsc}`,
	category: '传感器',
	prefix: 'TH',
	model: sensor.id,
	width: 50,
	height: 65,
	deviceId: '6d76cad8a08a4d499286afa703ae6831',
	symbolId: 'e307388abb5b46c9ba999c9e2ba73f4d',
	left: [1, 3, 4, 2],
	right: [5, 6, 7, 8, 9],
});
// Symbol geometry is host-specific. The device list and bus contracts live
// in the shared registry. Missing or unused drawings fail the build tests.
const moduleSymbols = [
	{
		name: 'BH1750', title: 'BH1750 · I²C 光照传感器 · 示例模块', prefix: 'LX', category: '传感器',
		width: 45, height: 48, left: [3, 4, 5], right: [1, 2],
		deviceId: '2e832e81e2a74c988b201236006204d2', symbolId: '276e1ee1f3ab43ffb7b8af0aa41cbcda',
	},
	{
		name: 'BMP280', title: 'BMP280 · I²C 气压与温度传感器 · 示例模块', prefix: 'BP', category: '传感器',
		width: 45, height: 48, left: [3, 4, 5], right: [1, 2, 6],
		deviceId: 'ba4d3d3cc54a4a3b9de2468357065e3b', symbolId: '7cc069f9878048e5b5b8b3d49cfcdc15',
	},
	{
		name: 'DHT11', title: 'DHT11 · 单线温湿度传感器 · 示例模块', prefix: 'TH', category: '传感器',
		width: 45, height: 34, left: [2], right: [1, 3],
		deviceId: 'acad370716df4ea281d3cac01823132d', symbolId: '3a8cebc10fe34003874283b819bc7223',
	},
	{
		name: 'L3GD20', title: 'L3GD20 · SPI 三轴陀螺仪 · 示例模块', prefix: 'GY', category: '传感器',
		width: 45, height: 50, left: [3, 4, 5], right: [1, 2, 6],
		deviceId: 'b36e9c64eb904c94800ed173d0afba60', symbolId: '01b8c623f9af4b4ea41bfd83d36e4d53',
	},
	{
		name: 'W25Q32JV', title: 'W25Q32JV · SPI Flash 4 MiB · 示例模块', prefix: 'FL', category: '存储器',
		width: 45, height: 52, left: [3, 4, 5, 6], right: [1, 2, 7, 8],
		deviceId: 'a95c87a8e88c4439ace1b220e72efdc6', symbolId: '1ab8f3e9164d4231975c9b95cfc913cb',
	},
] satisfies Omit<SymbolSpec, 'model'>[];
const sensorParts = pinEngines ? [...i2cSensors, ...pinSensors, ...storageModules].map(({ definition: def }) => {
	const spec = moduleSymbols.find(s => s.name === def.match.mpn);
	if (!spec) throw Error('未登记原理图符号 · ' + def.id);
	const numbers = [...spec.left, ...spec.right];
	if (numbers.length !== def.pins.length || !def.pins.every(p => numbers.includes(Number(p.number))))
		throw Error('器件符号与登记端子不一致 · ' + def.id);
	return part({ ...spec, model: def.id });
}) : [];
const serialSymbol = {
	category: '通信',
	width: 50,
	height: 35,
	left: [3, 4],
	right: [1, 2],
};
export const labMqtt = part({
	...serialSymbol,
	name: 'UART-MQTT',
	title: definition(mqttProfile).match.mpn,
	prefix: 'MQ',
	model: mqttProfile,
	deviceId: 'c7fc32f3101d4ccf81a4d0dfcd950ea2',
	symbolId: '9caedb4dc32e4f078a2b05a561c07a54',
});
export const labCom = part({
	...serialSymbol,
	name: 'UART-COM',
	title: definition(comProfile).match.mpn,
	prefix: 'COM',
	model: comProfile,
	deviceId: '6f1999789a6b44e883e9c8106824b587',
	symbolId: '55560e704ce74e438ed6d8c6d79cb741',
});
function displayPart(model: Definition, name: string, prefix: string, deviceId: string, symbolId: string, style: 'compact' | 'full' | 'plain') {
	const shape = displayGeometry.get(model.id)!;
	const size = style === 'compact' ? compactDisplaySize : style === 'full' ? shape : legacyDisplaySize;
	const glass = style === 'compact' ? { ...shape.icon, color: shape.color } : style === 'full' ? shape : undefined;
	const side = (...roles: string[]) => roles.map(role => Number(model.pins.find(pin => pin.role === role)!.number));
	return part({
		name, title: model.match.mpn, category: '显示屏', prefix, model: model.id,
		width: size.halfWidth, height: size.halfHeight, glass,
		left: side('GND', 'VCC'), right: side('SCL', 'SDA'), deviceId, symbolId,
	});
}
// Older pages may resolve the original IDs by detail. Never update their
// anchors in place or surface duplicate choices in the placement catalogue.
export const legacyDisplayParts = pinEngines ? [
	displayPart(oled, 'OLED 128×64', 'OLED', '28b625c588654397b597e173ff10d24a', '19aa939dd0e347e4bd2ddd1ee7a69cc5', 'plain'),
	displayPart(lcd, 'LCD1602', 'LCD', 'd2a5ec602e414e21b35194c7cba34d43', 'c6d84fbada624695931dd6fb18b93078', 'plain'),
	displayPart(oled, 'OLED 128×64', 'OLED', 'ab93f18923a6477f968cb9a4d7118a54', '72fe4ffdf57a4642841eb4079900f066', 'full'),
	displayPart(lcd, 'LCD1602', 'LCD', '08423e55afec402996062c3c6ec0eb5a', '4ee11c9077ac4e0aa5532aff09a23a48', 'full'),
] : [];
const displayParts = pinEngines ? [
	displayPart(oled, 'OLED 128×64', 'OLED', 'cfba05cfa3d049f5a7a05109cb1615f6', 'e2b1be64dd0847179d5b3c07a78b9c5e', 'compact'),
	displayPart(lcd, 'LCD1602', 'LCD', '71bf8c1a9a2a4589b031771e4300693a', '3d73c66352774335a9f3e3ae5b1521e6', 'compact'),
] : [];
export const labGenerator = pinEngines ? part({
	name: '信号发生器',
	title: '低压信号发生器',
	prefix: 'FG',
	model: generatorProfile,
	category: '仪器仪表',
	width: 45,
	height: 28,
	deviceId: 'c4d2f75597764637937f30620e9ac631',
	symbolId: '548bc5bf622147a2a79888104f87b4ed',
	left: [2],
	right: [1],
}) : undefined;
const mcuModules = [
	{
		model: 'st.stm32f103c8.virtual.v1', name: 'STM32F103C8', title: 'STM32F103C8 · 示例模块 · GPIO 与三总线',
		deviceId: '7ccb8036a1234819b026e5b3c8412702', symbolId: '3e9efe1778f94ecc9db07c0ca8a17978',
		power: ['VDD', 'NRST', 'GND'], indicators: ['PA0', 'PA1', 'PA2', 'PA3'],
	},
	{
		model: moduleId, name: 'STM32F429IG', title: 'STM32F429IG · 示例模块 · 三总线与串口 TX',
		deviceId: '12fbbab6baba456782ec0ef0c7125842', symbolId: 'cde7e2fc224449f299a90cd164461cdb',
		power: ['VDD', 'NRST', 'GND', 'PA9'], indicators: [],
	},
].filter(spec => registry.list('device').includes(spec.model)).map(({ power, indicators, ...spec }) => {
	const def = definition(spec.model);
	const ports = (roles: string[]) => roles.map(role => Number(def.pins.find(pin => pin.role === role)!.number));
	return part({
		...spec, prefix: 'U', category: '主控 · 示例模块', width: 52, height: 102, compact: true,
		left: ports([...power, ...indicators]),
		right: ports(['PB6', 'PB7', 'PB8', 'PB9', 'PB12', 'PB13', 'PB14', 'PB15']),
	});
});

// Fixed namespaces separate physical packages, ESP adapters, STM32 GPIO
// adapters and SVD-based machines. Encode the complete target key so IDs are
// independent of catalogue order, locale, titles and installed peer models.
function catalogueIds(group: '1' | '2' | '3' | '4', target: string) {
	const key = target.replace(/^stm32/, '');
	if (!/^[a-z0-9.]{1,12}$/.test(key))
		throw new Error(`无法编码主控型号 ${target}`);
	const suffix = Array.from(key, c => c.charCodeAt(0).toString(16)).join('').padEnd(24, '0');
	return { deviceId: '70726cd' + group + suffix, symbolId: '70726c5' + group + suffix };
}

function controllerSymbol(def: Definition) {
	const target = targets.get(def.id);
	const { mpn, footprint, lcsc } = def.match;
	const isPackage = footprint !== 'virtual';
	const esp = target.id.startsWith('esp32');
	const machine = target.id.endsWith('.soc');
	const category = isPackage ? '主控 · 完整封装' : esp ? '主控 · ESP 虚拟转接'
		: machine ? '主控 · STM32 整机调试' : '主控 · STM32 GPIO 调试';
	const model = mpn.split(' · ')[0];
	const name = isPackage ? mpn : esp ? model : model + (machine ? ' · 整机' : ' · GPIO');
	const purpose = isPackage ? `${footprint} 完整封装 · ${lcsc}`
		: esp ? '虚拟转接 · GPIO / I²C0 / SPI2 DMA / UART1 DMA'
			: machine ? 'SVD 虚拟端口调试' : '虚拟转接 · A/B/C 端口调试';
	// Package pin numbers follow the registered pinout, not GPIO offsets.
	// Fill the right column from bottom to top on physical LQFP symbols.
	const pins = def.pins.map(pin => Number(pin.number));
	const half = Math.ceil(pins.length / 2);
	const pitch = half > 20 ? 14 : 20;
	const right = pins.slice(half);
	return part({
		...catalogueIds(isPackage ? '1' : esp ? '2' : machine ? '3' : '4', target.id),
		name, title: `${name} · ${purpose}`, model: def.id, category, prefix: 'U',
		width: Math.max(75, name.length * 4), height: Math.ceil((30 + pitch * half) / 10) * 5,
		left: pins.slice(0, half), right: isPackage ? right.reverse() : right, pitch,
	});
}

const controllers = registry.entries('device')
	.filter(([id, def]) => def.category === 'mcu' && (id === s3Adapter.id
		|| /^st\.stm32.*\.lqfp\d+\.v1$/.test(id) || id.endsWith('.debug.virtual.v1')))
	.map(([, def]) => controllerSymbol(def));
const controllerModels = new Set([labC3, ...mcuModules, ...controllers].map(s => s.model));

function powerIds(id: string) {
	const suffix = Array.from(id.replace(/[^a-z0-9]/g, ''), c => c.charCodeAt(0).toString(16)).join('').padEnd(30, '0');
	if (suffix.length !== 30) throw Error('电源符号标识过长 ' + id);
	return { deviceId: 'ad' + suffix, symbolId: 'ae' + suffix };
}
const analogParts = pinEngines ? [
	...regulators.slice(1).map(r => part({ ...powerIds(r.id), name: r.mpn, model: r.id, prefix: 'U', category: '电源',
		title: r.mpn + ' · ' + r.volts + ' V 线性稳压器', width: 60, height: 45, left: [r.input, r.ground], right: [r.output] })),
	...powerModels.filter(m => ['INLET','HIGH','ELOAD'].includes(m.model)).map(m => part({
		...powerIds(m.id.replace('prelude.', 'p.')), name: m.mpn, model: m.id, category: '电源',
		prefix: m.model === 'ELOAD' ? 'EL' : m.model === 'HIGH' ? 'Q' : 'J',
		title: m.mpn + (m.model === 'HIGH' ? ' · 外部 PWM 控制功率级' : m.model === 'ELOAD' ? ' · 恒流 / 恒阻 / 恒功率' : ' · 可开关供电入口'),
		width: 60, height: 55, left: m.model === 'HIGH' ? [1, 3, 2] : [2], right: m.model === 'HIGH' ? [4] : [1],
	})),

	part({ name: 'Buck', model: 'generic.buck', title: 'Buck · 降压开关控制器 · EN / FB / SW', prefix: 'U', category: '电源',
		deviceId: '1b6ea95ad048409eaecc55ba697f93a3', symbolId: '9a5ef32bcccf4fc897be26c8b916c54e',
		width: 45, height: 50, left: [1, 3, 2], right: [5, 4] }),
	part({ name: 'Boost', model: 'generic.boost', title: 'Boost · 升压开关控制器 · EN / FB / SW', prefix: 'U', category: '电源',
		deviceId: '2e4cc04ae7684a72aeba6b88d1539c43', symbolId: '70f822bb007f41d2827a9bd306d60ef9',
		width: 45, height: 50, left: [1, 3, 2], right: [5, 4] }),
	part({ name: 'OPAMP', model: 'generic.opamp', title: 'OPAMP · 单电源运算放大器 · IN+ / IN−', prefix: 'U', category: '模拟电路',
		deviceId: 'ddced06073974cc69b243aa628f51090', symbolId: '3200cf88ab0546769dbb6b5c386a9abf',
		width: 45, height: 50, left: [1, 2], right: [3, 5, 4] }),
	part({ name: '交互开关', model: 'bzcn.tsa016', title: '交互开关 · 单击通断 · 1/2 与 3/4', prefix: 'SW', category: '基础电路',
		deviceId: 'f802e7b951ad49fe8378623e7a687f2d', symbolId: 'a124f0390f3e474fa8efaa0f74b53da6',
		width: 45, height: 50, left: [1, 2], right: [3, 4] }),
	part({ name: 'NE555', model: 'ti.ne555', title: 'NE555 · 单稳态 / 无稳态定时器 · 5V', prefix: 'U', category: '定时器',
		deviceId: 'd4ae09b141fa4eee89b7d566b85aff21', symbolId: '806bc18503bc4870a6d8a2ad93511862',
		width: 55, height: 60, left: [4, 2, 6, 5], right: [8, 7, 3, 1] }),
	part({ name: 'N-MOS', model: 'generic.nmos', title: 'N 沟道 MOSFET · 低侧开关 / PWM · G S D', prefix: 'Q', category: '基础电路',
		deviceId: 'dc23e2b21f7c49a5bc54f6a77df41c81', symbolId: 'd198b03c36424077bd4507a06e3db307',
		width: 35, height: 35, left: [1], right: [3, 2] }),
	part({ name: 'LDO-3V3', model: 'generic.ldo33', title: '通用 3.3 V 线性稳压器 · 限流 150 mA', prefix: 'U', category: '电源',
		deviceId: 'e473bf6ba70b4f62af7cb9bbed49c601', symbolId: '143901483884473ebb1e45175ec4202a',
		width: 40, height: 35, left: [1, 2], right: [3] }),
	...[
		['电容', 'generic.capacitor', 'C', '100 nF · 充放电 / RC 定时', '1966f20c11db4a3085d1408c89fb236b', '488565ad8bef44648705046077f0ab7a'],
		['电感', 'generic.inductor', 'L', '10 mH · 储能 / RL 续流', 'a43c049915a446559c2fa5a8c97dfcf6', '6360257ef91944ec891483a73d23ec74'],
		['硅二极管', 'generic.diode', 'D', '续流 / 整流 · 1 K / 2 A', 'f6a92bc5375b41f282675238d04a36e3', 'b196640dce674f299dd7c49ab77bb150'],
	].map(([name, model, prefix, title, deviceId, symbolId]) => part({
		name, model, prefix, title, deviceId, symbolId, category: '基础电路', width: 15, height: 12, left: [1], right: [2],
	})),
] : [];

export const labParts = [
	labC3, ...mcuModules, labSht, ...(labGenerator ? [labMqtt, labCom, labGenerator] : []),
	...sensorParts, ...displayParts, ...analogParts, ...controllers,
];
export function hasLabController(items: ISCH_PrimitiveComponent[]) {
	return items.some(p => controllerModels.has(String(p.getState_OtherProperty()?.[labKey] ?? '')));
}
