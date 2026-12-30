import assert from 'node:assert/strict';
import test from 'node:test';
import { device, target } from '../../../kernel/stm32f4/target.ts';
import { bindingModels } from '../../src/bindings.ts';
import { convert } from '../../src/board.ts';
import { exampleImage, exampleOptions, isExampleAction, mqttExample } from '../../src/firmware-examples.ts';
import { FirmwareLog } from '../../src/firmware-log.ts';
import { targets } from '../../src/firmware.ts';
import { defaultMqttConfig, MqttBridge, validateMqttConfig } from '../../src/mqtt/index.ts';
import { serialCommand, serialNotification } from '../../src/mqtt/serial.ts';
import { capture, exportLog, logFormat } from '../../src/report.ts';
import { Simulation } from '../../src/session.ts';
import { sensorWiring } from '../../src/signals/wiring.ts';
import { fixture, symbols } from './fixture.mjs';
import { OfflineBroker } from './mqtt-broker.mjs';

test('主控模型与接线映射不预选实验，只有插件示例目录声明实验资源和端口', () => {
	for (const model of bindingModels().filter(m => m.category === 'mcu')) {
		assert.equal('example' in model, false);
		assert.equal('thermal' in targets.get(model.id), false);
	}
	assert.deepEqual(exampleOptions('esp32c3', true).thermalPins, [5, 6, 7]);
	assert.deepEqual(exampleOptions('esp32s3', true).thermalPins, [8, 9, 38]);
	const first = exampleOptions('stm32f103c8', true);
	first.thermalPins.length = 0;
	assert.deepEqual(exampleOptions('stm32f103c8', true).thermalPins, [23, 22, 5]);
	assert.equal(exampleImage('thermalDemo', 'stm32f103c8', true).asset, 'thermal-stm32f103.bin');
	assert.equal(exampleOptions('esp32c3', false).thermalPins, undefined);
	assert.equal(exampleOptions('esp32c3', false).serialHint, undefined);
	assert.equal(exampleOptions(target.id, true).thermalDemo, false);
	assert.throws(() => exampleImage('thermalDemo', target.id, true), /主控/);
	assert.throws(() => exampleImage('mappingDemo', 'esp32c3', false), /逐位/);
	assert.throws(() => exampleImage('textDemo', 'esp32s3', true), /ESP32-C3/);
	assert.equal(exampleImage('mqttDemo', 'esp32c3', true).asset, 'mqtt-at.bin');
	assert.equal(isExampleAction('toString'), false);
	assert.equal(isExampleAction('thermal.bin'), false);
});

test('传感器缺少接线适配器必须报错，不能因分类相同就套用 SHT31', () => {
	const board = { pinSimulation: true, sensors: [{ profile: 'test.unknown', ref: 'TH7' }] };
	assert.throws(() => sensorWiring(board, net => net, '3V3', 'GND'), /未注册传感器.*test\.unknown/);
});

test('主控直流记录只显示引脚，图上其他 LED 仍参与求解', () => {
	const raw = fixture();
	const board = convert(symbols(raw), raw.components, []);
	const sim = new Simulation(board, { cycles: () => 0, cycles_per_us: () => 1 }, new Uint8Array(), undefined, {});
	sim.engine = undefined;
	sim.cpu.gpio_state = () => [];
	sim.cpu.gpio_set_input = () => {};
	sim.out = sim.enabled = 1 << 4;
	sim.sync();
	assert.ok(sim.state.currents.get('instance-D7') > 0);
	assert.match(sim.trace[0], /IO4出1/);
	assert.doesNotMatch(sim.trace[0], /亮灯|D7|D3/);
});

test('导出按主控实例取程序和时间基准，非 ESP 原始输出不冒充结构化 ESP_LOG', (t) => {
	const raw = fixture();
	const board = convert(symbols(raw), raw.components, []);
	const get = targets.get.bind(targets);
	t.mock.method(targets, 'get', profile => profile === device.id ? target : get(profile));
	const primary = new FirmwareLog();
	const selected = new FirmwareLog();
	primary.append('I (1) TAG: primary\n');
	selected.append('I (1) TAG: raw\nserial text\r\n');
	const part = { uid: 'second', profile: device.id };
	const clock = ticks => ({ cycles_per_us: () => ticks, cycles: () => ticks * 5 });
	const sim = {
		board,
		cpu: clock(160),
		console: primary,
		samplesFor: () => [],
		sampleCount: 0,
		engine: { runInterval() {} },
		processors: [{ binding: { part }, cpu: clock(720), console: selected }],
	};
	const run = { startedAt: '2026-01-01', file: 'normal.bin', connections: {} };
	const data = capture(sim, part.uid);
	const txt = exportLog(run, data, true, 'txt');
	assert.match(txt.name, /^firmware-log-/);
	assert.ok(txt.content.endsWith(selected.raw));
	assert.doesNotMatch(txt.content, /ESP_LOG|primary/);
	const json = exportLog(run, data, true, 'jsonl').content.trim().split('\n').map(JSON.parse);
	assert.equal(json[0].ticksPerUs, 720);
	assert.equal(json[0].simUs, 5);
	assert.equal(json[0].target, target.id);
	assert.doesNotMatch(json[0].clock, /c3|MHz/);
	assert.deepEqual(json.slice(1), [{ type: 'uart', text: selected.raw }]);
	assert.equal(logFormat(board.mcu.profile), 'esp_log');
	const esp = exportLog(run, capture(sim), false, 'txt');
	assert.match(esp.name, /^esp-log-/);
	assert.match(esp.content, /ESP_LOG 1 lines/);
	assert.throws(() => capture(sim, 'absent'), /主控实例/);
});

test('MQTT 不继承课堂主题，AT 能留空，透传和映射须明确选择，用户可定义转速和使能', () => {
	const config = { ...defaultMqttConfig(), url: 'ws://127.0.0.1:58083/mqtt' };
	for (const key of Object.keys(mqttExample.fields))
		assert.equal(config[key], '');
	validateMqttConfig(config);
	for (const mode of ['mapping', 'transparent']) {
		const blank = { ...config, mode };
		assert.throws(() => validateMqttConfig(blank), /主题/);
		let calls = 0;
		const bridge = new MqttBridge(blank, { event() {}, serial() {} }, () => calls++);
		bridge.start({ authorizedUrl: config.url });
		assert.equal(calls, 0);
		validateMqttConfig({ ...blank, ...mqttExample.fields });
	}
	const broker = new OfflineBroker();
	const events = [];
	const at = new MqttBridge(config, { event: e => events.push(e), serial() {} }, broker.transport);
	try {
		at.start({ authorizedUrl: config.url });
		assert.equal(events.at(-1).connected, true);
		assert.ok(!events.some(e => e.topic));
		at.receive('AT+MQTTSUB=0,"motor/command",0');
		assert.equal(events.at(-1).topic, 'motor/command');
	}
	finally { at.stop(); }
	const custom = { ...config, mode: 'mapping', upTopic: 'motor/data', downTopic: 'motor/control', upKey: 'RPM', downKey: 'EN', upField: 'speed', downField: 'enabled' };
	validateMqttConfig(custom);
	assert.equal(serialCommand(custom, 'RPM=1500').payload, '{"speed":1500}');
	assert.equal(serialNotification(custom, custom.downTopic, '{"enabled":1}'), 'EN=1');
	assert.throws(() => serialCommand(custom, 'T=26.5'), /不匹配/);
});

test('三份工程使用相同的示例名称、接线提示和固件目标约束', () => {
	const expected = [
		['thermalDemo', 'thermal', '温控灯', 'thermal.bin', 'IO5'],
		['pwmDemo', 'pwm', 'PWM 与仪器', 'pwm-layout-c3.bin', 'IO6'],
		['displaysDemo', 'displays', 'LCD 与 OLED', 'cat-typing-c3.bin', '0x3C'],
	];
	for (const [action, id, title, file, hint] of expected) {
		assert.equal(isExampleAction(action), true);
		const menu = exampleOptions('esp32c3', true, {}, id);
		const button = menu.examples.find(item => item.action === action);
		assert.equal(button.title, title);
		assert.equal(button.hint, menu.activeExampleHint);
		assert.ok(button.hint.includes(hint));
		const { asset, example } = exampleImage(action, 'esp32c3', true);
		assert.equal(asset, file);
		assert.equal(example, id);
		assert.throws(() => exampleImage(action, 'esp32c3', false), /逐位/);
		if (id !== 'thermal') {
			assert.throws(() => exampleImage(action, 'esp32s3', true), /ESP32-C3/);
			assert.equal(exampleOptions('esp32s3', true, {}, id).activeExampleHint, undefined);
		}
	}
});

test('切换到同 UID 的新工程后，旧工程迟到的 Flash 失败不能污染当前绑定', async () => {
	const { FirmwareBank } = await import('../../src/firmware-bank.ts');
	const { FlashUnavailable } = await import('../../src/flash-store.ts');
	const raw = fixture();
	const board = convert(symbols(raw), raw.components, []);
	const part = board.mcu;
	const original = { project: 'a', frame: 'frame', source: 'source' };
	const other = { ...original, project: 'b' };
	const read = Promise.withResolvers();
	const write = Promise.withResolvers();
	const warnings = [];
	const bank = new FirmwareBank({ read: () => read.promise, write: () => write.promise }, message => warnings.push(message));
	const pending = bank.restore(board, original);
	bank.prepare(board, other);
	read.reject(new Error('旧工程文件无效'));
	await pending;
	assert.equal(bank.faults.size, 0);
	bank.prepare(board, original);
	const saving = bank.program(part, { name: 'a.bin', uid: part.uid, profile: part.profile, target: 'esp32c3', bytes: Uint8Array.of(1) });
	bank.prepare(board, other);
	write.reject(new FlashUnavailable('denied'));
	await assert.rejects(saving, /主控已变化/);
	assert.equal(bank.images.size, 0);
	assert.deepEqual(warnings, []);
});
