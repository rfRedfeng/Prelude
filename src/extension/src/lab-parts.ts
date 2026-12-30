import type { Definition } from './registry.ts';
import { oled, lcd } from '../../core/devices/displays.ts';
import sensor from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };
import { compactDisplaySize, displayGeometry, glassY, legacyDisplaySize, pinLength, pinPitch } from './display-layout.ts';
import { body, comProfile, definition, mqttProfile } from './registry.ts';
import { c3Module, pinEngines } from './signals/esp-profiles.ts';

// The system monitor lets the editor export the component and run ERC.
// All pins, including the monitor pin, belong to the same electrical board.
export function monitorProperties(system: string) {
	const monitor = body('probe').uuid;
	return {
		'Sim Model': monitor,
		'Sim Model Title': 'PRV',
		'Sim Model Path': system,
		'SimulIDE Params': JSON.stringify({
			baseModel: { Category: 'Probe', Pins: '1=Probe', Name: 'PRV', modelData: '', description: '' },
			overrides: {},
			sourceUuid: monitor,
			sourcePath: system,
			version: 1,
		}),
	};
}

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
	glass?: { width: number; height: number; color: string };
}

function nativeSymbol(spec: SymbolSpec, def: Definition) {
	const { width: w, height: h } = spec;
	const rows: unknown[][] = [
		['DOCTYPE', 'SYMBOL', '1.1'],
		['HEAD', { originX: 0, originY: 0, version: '2', maxId: 150, symbolType: 2 }],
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
	const pins = def.pins.map(({ number, label }) => {
		const right = spec.right.includes(+number);
		const i = (right ? spec.right : spec.left).indexOf(+number);
		const sign = right ? 1 : -1;
		const x = sign * (w + pinLength);
		const y = spec.glass ? glassY + (0.5 - i) * pinPitch : h - 30 - 20 * i;
		if (i === -1 || y <= -h)
			throw new Error(`${spec.name} 缺少端子 ${label}`);
		const n = 10 + Number(number) * 4;
		const id = `e${n}`;
		rows.push(
			['PIN', id, 1, 1, x, y, pinLength, right ? 180 : 0, '#409de0', 0, 0],
			['ATTR', `e${n + 1}`, id, 'NAME', label, 0, 1, sign * (w - 5), y, 0, right ? 'pinR' : 'pinL', 0],
			['ATTR', `e${n + 2}`, id, 'NUMBER', number, 0, 1, sign * (w + 10), y + 5, 0, 'num', 0],
			['ATTR', `e${n + 3}`, id, 'Pin Type', 'Passive', 0, 0, null, null, 0, 'pinL', 0],
		);
		return { name: label, number, x, y };
	});
	return { pins, source: `${rows.map(r => JSON.stringify(r)).join('\n')}\n` };
}

function part(spec: SymbolSpec) {
	const def = definition(spec.model);
	return {
		...spec,
		...nativeSymbol(spec, def),
		attributes: (system?: string): Record<string, string> => ({
			...(system ? monitorProperties(system) : {}),
			'Value': spec.name,
			[labKey]: spec.model,
			[labVersion]: String(def.version),
			'Cosim Library': '扩展库',
		}),
	} satisfies CatalogPart & { pins: unknown[] };
}

export const labC3 = part({
	name: 'ESP32-C3',
	title: 'ESP32-C3 · 固件主控',
	category: '主控',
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
	title: 'SHT31 · 温湿度传感器',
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
export const labParts = [labC3, labSht, ...(pinEngines ? [labMqtt, labCom] : []), ...displayParts];
export function hasLabController(items: ISCH_PrimitiveComponent[]) {
	return items.some(p => p.getState_OtherProperty()?.[labKey] === labC3.model);
}
