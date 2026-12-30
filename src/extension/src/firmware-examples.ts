const thermal = new Map([
	['esp32c3', 'thermal.bin'],
	['esp32s3', 'thermal-s3.bin'],
	['stm32f103c8', 'thermal-stm32f103.bin'],
]);

// Stable identifiers for files written by FlashStore and for the MCP contract.
// Project placement, restore and RPC resolve registered images, never arbitrary paths.
export const bundledActions = {
	thermal: 'thermalDemo',
	pwm: 'pwmDemo',
	displays: 'displaysDemo',
	buses: 'busesDemo',
	mqtt: 'mqttDemo',
	mapping: 'mappingDemo',
	text: 'textDemo',
} as const;
export type BundledExample = keyof typeof bundledActions;

export function isBundledExample(value: unknown): value is BundledExample {
	return typeof value === 'string' && Object.hasOwn(bundledActions, value);
}

const c3Examples = {
	pwmDemo: {
		title: 'PWM 与仪器', asset: 'pwm-layout-c3.bin', integrated: true,
		example: 'pwm',
	},
	displaysDemo: {
		title: 'LCD 与 OLED', asset: 'cat-typing-c3.bin', integrated: true,
		example: 'displays',
	},
	demo: { title: '灯控示例', asset: 'leds.bin', integrated: false },
	sensorDemo: { title: 'SHT31 测温示例', asset: 'sensor.bin', integrated: false },
	mqttDemo: { title: '串口 MQTT · AT', asset: 'mqtt-at.bin', example: 'mqtt', integrated: true },
	mappingDemo: { title: '串口 MQTT · 字段映射', asset: 'mqtt-map.bin', example: 'mapping', integrated: true },
	textDemo: { title: '串口透传 · 温控灯', asset: 'mqtt-text.bin', example: 'text', integrated: true },
} as const;

export type ExampleAction = 'thermalDemo' | 'busesDemo' | keyof typeof c3Examples;

export const mqttExample = {
	title: '温控灯',
	fields: {
		upTopic: 'lab/01/temperature',
		downTopic: 'lab/01/led',
		upKey: 'T',
		downKey: 'LED',
		upField: 'temperature',
		downField: 'led',
	},
} as const;

export function isExampleAction(action: unknown): action is ExampleAction {
	return action === 'busesDemo' || action === 'thermalDemo' || (typeof action === 'string' && Object.hasOwn(c3Examples, action));
}

export function exampleImage(action: ExampleAction, target: string, integrated: boolean): { title: string; asset: string; example?: BundledExample } {
	if (action === 'busesDemo') {
		if (!integrated || target !== 'stm32f429ig') throw Error('三总线与 OLED 需要 STM32F429IG');
		return { title: '三总线与 OLED', asset: 'f429-bus-display.bin', example: 'buses' };
	}
	if (action === 'thermalDemo') {
		const asset = thermal.get(target);
		if (!integrated || !asset)
			throw new Error('温控灯示例需要匹配的主控和逐位仿真内核');
		return { title: '温控灯示例', asset, example: 'thermal' };
	}
	const item = c3Examples[action];
	if (target !== 'esp32c3' || (item.integrated && !integrated))
		throw new Error(item.integrated ? '此示例需要 ESP32-C3 和逐位仿真内核' : '此示例仅适用于 ESP32-C3');
	if ('example' in item)
		return { title: item.title, asset: item.asset, example: item.example };
	return { title: item.title, asset: item.asset };
}
