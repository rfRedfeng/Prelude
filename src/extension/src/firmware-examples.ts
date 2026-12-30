// Only the plugin ships these example images. Their pin assignments and
// teaching notes do not describe a processor or a user-supplied binary.
const thermal = new Map([
	['esp32c3', { asset: 'thermal.bin', pins: [5, 6, 7] }],
	['esp32s3', { asset: 'thermal-s3.bin', pins: [8, 9, 38] }],
	['stm32f103c8', { asset: 'thermal-stm32f103.bin', pins: [23, 22, 5] }],
]);

const c3Examples = {
	demo: { title: '灯控示例', label: '灯控示例', asset: 'leds.bin', integrated: false },
	sensorDemo: { title: 'SHT31 测温示例', label: '测温示例', asset: 'sensor.bin', integrated: false },
	mqttDemo: { title: '串口 MQTT · AT', label: 'MQTT · AT', asset: 'mqtt-at.bin', integrated: true },
	mappingDemo: { title: '串口 MQTT · 字段映射', label: '字段映射', asset: 'mqtt-map.bin', integrated: true },
	textDemo: { title: '串口透传 · 温控灯', label: '串口透传', asset: 'mqtt-text.bin', integrated: true },
} as const;

export type ExampleAction = 'thermalDemo' | keyof typeof c3Examples;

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
	return action === 'thermalDemo' || (typeof action === 'string' && Object.hasOwn(c3Examples, action));
}

export function exampleImage(action: ExampleAction, target: string, integrated: boolean): { title: string; asset: string; example?: 'thermal' } {
	if (action === 'thermalDemo') {
		const item = thermal.get(target);
		if (!integrated || !item)
			throw new Error('温控灯示例需要匹配的主控和逐位仿真内核');
		return { title: '温控灯示例', asset: item.asset, example: 'thermal' };
	}
	const item = c3Examples[action];
	if (target !== 'esp32c3' || (item.integrated && !integrated))
		throw new Error(item.integrated ? '串口教学示例需要 ESP32-C3 和逐位仿真内核' : '此示例仅适用于 ESP32-C3');
	return { title: item.title, asset: item.asset };
}

export function exampleOptions(target: string, integrated: boolean, names: Record<number, string> = {}, selected?: string) {
	const demo = integrated ? thermal.get(target) : undefined;
	const legacyExamples = target === 'esp32c3';
	const examples: { action: string; title: string; hint?: string }[] = [];
	const thermalActive = selected === 'thermal' && !!demo;
	if (demo) {
		const [sda, scl, led] = demo.pins.map(io => names[io] ?? `IO${io}`);
		examples.push({ action: 'thermalDemo', title: '温控灯', hint: `温控灯 · SDA → ${sda}  SCL → ${scl}  LED → ${led}。≥ 30 °C 亮，≤ 28 °C 灭，中间保持原状态。` });
	}
	const serialHint = integrated && legacyExamples ? '串口示例共用温控灯接线，另接 IO4 → RX、IO3 ← TX。双击连接器选择对应模式，115200 8N1。' : undefined;
	if (legacyExamples) {
		for (const [action, item] of Object.entries(c3Examples)) {
			if (!item.integrated || integrated)
				examples.push({ action, title: item.label, hint: item.integrated ? serialHint : undefined });
		}
	}
	return {
		examples,
		activeExampleHint: thermalActive ? examples.find(item => item.action === 'thermalDemo')?.hint : undefined,
		// Compatibility fields for pre-existing consumers of the private telemetry.
		legacyExamples,
		thermalActive,
		thermalDemo: !!demo,
		thermalPins: demo?.pins.slice(),
		serialHint,
	};
}
