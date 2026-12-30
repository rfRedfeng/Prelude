import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import JSZip from 'jszip';
import { compileBindings } from '../../src/bindings.ts';
import { defaults } from '../../src/circuit.ts';
import { mqttExample } from '../../src/firmware-examples.ts';
import { targets } from '../../src/firmware.ts';
import { configureMqtt, MqttPanel } from '../../src/mqtt-panel.ts';
import { defaultMqttConfig } from '../../src/mqtt/config.ts';
import { comProfile } from '../../src/registry.ts';
import { Recorder } from '../../src/signals/recorder.ts';
import { createTimedRuntime } from '../../src/timed-runtime.ts';
import { OfflineBroker } from './mqtt-broker.mjs';
import { mqttSource, mqttThermal } from './mqtt-fixture.mjs';

test('会话设置按器件保存，改身份不复用旧凭据，外联需逐次指定地址授权', () => {
	const config = { ...defaultMqttConfig(), provider: 'generic', url: 'wss://local.invalid/mqtt', username: 'demo' };
	const request = { config, baud: 115200 };
	assert.throws(() => configureMqtt(request), /确认/);
	const consent = { ...request, authorizedUrl: config.url };
	const first = configureMqtt({ ...consent, secret: 'test', config: { ...config, secret: 'not-a-setting' } });
	assert.ok(!('secret' in first.config));
	assert.equal(configureMqtt(consent, first).access.secret, 'test');
	assert.equal(configureMqtt({ ...consent, config: { ...config, username: 'other' } }, first).access.secret, '');
	assert.equal(configureMqtt({ ...request, config: defaultMqttConfig() }, first).access, undefined);
	assert.throws(() => configureMqtt({ ...consent, baud: 12 }), /波特率/);
	const tcp = { ...request, config: { ...config, url: 'mqtt://127.0.0.1:51883' }, authorizedUrl: 'mqtt://127.0.0.1:51883' };
	assert.throws(() => configureMqtt(tcp), /连接码/u);
	assert.ok(configureMqtt({ ...tcp, bridgeCode: 'e'.repeat(32) }).bridgeCode);
	const board = mqttThermal();
	const panel = new MqttPanel();
	const prior = globalThis.eda;
	const messages = [];
	try {
		globalThis.eda = { sys_MessageBus: { publish: (...args) => messages.push(args) } };
		panel.receive({ ...consent, secret: 'test-token', slot: 1, action: 'save' }, ['U1', 'MQ1'], board, undefined, false);
		assert.equal(messages[0][1].hasSecret, true);
		assert.ok(!JSON.stringify(messages).includes('test-token'));
		assert.equal(panel.prepare(board).get('MQ1').access.secret, 'test-token');
		panel.finish({});
		assert.equal(panel.prepare(board).get('MQ1').access, undefined);
	}
	finally { globalThis.eda = prior; }
});

if (process.env.COSIM_TEST_INTEGRATED) {
	const { version } = JSON.parse(readFileSync('extension.json'));
	const zip = await JSZip.loadAsync(readFileSync(`build/dist/${process.env.COSIM_DEBUG === '1' ? 'debug/' : ''}local-simulide-cosim_v${version}.eext`), { checkCRC32: true });
	const asset = name => zip.file(`dist/${name}`).async('uint8array');
	const script = (await zip.file('iframe/analyzer.html').async('string')).split('<script id="decoders">')[1].split('</script>')[0];
	const decode = compileFunction(`${script}\nreturn decode;`)();

	async function start(t, mode = 'at', { board = mqttThermal(), baud = 115200 } = {}) {
		const example = { at: 'at', mapping: 'map', transparent: 'text' }[mode];
		const image = targets.bind(board.mcu, example, await asset(`mqtt-${example}.bin`));
		const broker = new OfflineBroker();
		const url = 'ws://127.0.0.1:58083/mqtt';
		const mqtt = new Map([['MQ1', { config: { ...defaultMqttConfig(), ...mqttExample.fields, mode, url }, baud, access: { authorizedUrl: url } }]]);
		const send = (value, topic = 'lab/01/led') => broker.deliver(topic, new TextEncoder().encode(value));
		const sim = await createTimedRuntime({ board, asset, image, mqtt, mqttTransport: () => broker.transport, electrical: defaults(), inputs: new Map() });
		const { cpu, engine } = sim;
		t.after(() => {
			engine.stop();
			cpu.free();
		});
		const device = engine.peripherals.connectors.get('MQ1');
		const com = engine.peripherals.terminals.get('MQ1');
		const now = () => cpu.cycles() / cpu.cycles_per_us() / 1000;
		const recorder = new Recorder();
		sim.recorder = recorder;
		recorder.begin([{ channel: 'GND', net: 'GND' }, { channel: 'D0', net: board.gpio.get(4) }, { channel: 'D1', net: board.gpio.get(3) }]);
		recorder.request(1500);
		function run(ms) {
			while (now() < ms) {
				const before = now();
				engine.runInterval(sim, Math.min(500, (ms - now()) * 100), false);
				assert.ok(now() > before);
			}
			return sim.state.currents.get('LED1');
		}
		return { sim, device, com, recorder, run, send };
	}

	function capture(recorder) {
		recorder.stop();
		const { id, count, end } = recorder.status(false).segment;
		const rows = [];
		for (let i = 0; rows.length < count; i++) rows.push(...recorder.chunk(id, i).rows);
		return [1, 2].map((x) => {
			const frames = decode(rows, end, { x, threshold: 1.65, protocol: 'uart', baud: 115200 });
			assert.ok(!frames.some(f => f.check === '帧错误'));
			return String.fromCharCode(...frames.map(f => Number.parseInt(f.data, 16)));
		});
	}

	test('集成包 · 每个通信窗口有独立实例，所有平台共用同一 MQTT 连接表单', async () => {
		const grip = readFileSync('iframe/sizing.js', 'utf8');
		for (const name of ['com', 'mqtt']) {
			for (let slot = 0; slot < 16; slot++) {
				const html = await zip.file(`dist/${name}-${slot}.html`).async('string');
				assert.ok(html.includes(`const slot=${slot};`));
				assert.ok(html.includes(`<script>${grip}</script>`), `${name}-${slot} 在独立窗口里必须自带缩放脚本`);
				assert.doesNotMatch(html, /\bsrc\s*=\s*["'][^"']*sizing\.js/i);
				if (name === 'mqtt') {
					assert.match(html, /通用 MQTT/u);
					assert.doesNotMatch(html, /name="provider"|产品密钥|离线下行/u);
				}
			}
		}
	});

	for (const mode of ['at', 'mapping', 'transparent']) {
		test(`集成包 · ${mode} 固件读温度，断言真实电压解码、订阅下行、LED 电流与回报`, async (t) => {
			const { device, sim, recorder, run, send } = await start(t, mode);
			const topic = 'lab/01/temperature';
			const state = 'lab/01/led/state';
			const payloads = key => device.report().events.filter(e => e.topic === key && e.type === 'pub').map(e => e.payload);
			const mapping = mode === 'mapping';
			const down = bit => send(mapping ? JSON.stringify({ led: bit }) : String(bit));
			assert.equal(run(590), 0);
			assert.equal(payloads(topic).at(-1), mapping ? '{"temperature":22.5}' : '22.50');
			send('1', 'lab/other');
			assert.equal(run(620), 0);
			down(1);
			const ma = run(675);
			assert.ok(ma > 3.50 && ma < 3.53);
			down(0);
			assert.equal(run(735), 0);
			sim.sensor.environment.configure(735000, sim.sensor.inputs.map(i => ({ ...i, value: i.name === 'temperature' ? 31.5 : i.value })));
			assert.equal(run(1150), 0);
			assert.equal(payloads(topic).at(-1), mapping ? '{"temperature":31.5}' : '31.50');
			if (mode !== 'transparent')
				assert.deepEqual(payloads(state), mapping ? ['{"led":1}', '{"led":0}'] : ['1', '0']);
			const [out, reply] = capture(recorder);
			assert.equal(device.report().errors, 0);
			if (mode === 'at') {
				assert.ok(out.includes('AT+MQTTSUB=0,"lab/01/led",0\r\n'));
				assert.ok(out.includes('AT+MQTTPUB=0,"lab/01/temperature","31.50",0,0\r\n'));
				assert.ok(reply.includes('+MQTTSUBRECV:0,"lab/01/led",1,1\r\n'));
				assert.ok(reply.includes('+MQTTSUBRECV:0,"lab/01/led",1,0\r\n'));
			}
			else {
				assert.ok(out.includes(mapping ? 'T=31.50\r\n' : '31.50\r\n'));
				assert.ok(reply.includes(mapping ? 'LED=1\r\nLED=0\r\n' : '1\r\n0\r\n'));
			}
			t.diagnostic(JSON.stringify({ mode, readings: payloads(topic), ma, samples: recorder.status(false).segment.count, out, reply }));
		});
	}

	test('集成包 · AT 模式断 TX、断 RX 或波特率错配均不能完成订阅确认与上报', async (t) => {
		for (const pin of [3, 4, 0]) {
			const board = mqttThermal();
			if (pin)
				board.parts.find(p => p.uid === 'MQ1').nets[pin] = `\0open.${pin}`;
			const { run, device, send } = await start(t, 'at', { board, baud: pin ? 115200 : 57600 });
			run(590);
			send('1');
			assert.equal(run(640), 0);
			const report = device.report();
			assert.ok(!report.events.some(e => e.type === 'pub'));
			if (pin === 3)
				assert.equal(report.rxBytes, 0);
			if (pin === 4)
				assert.ok(report.events.some(e => e.type === 'sub'));
			if (!pin)
				assert.ok(report.errors > 0);
		}
	});

	test('集成包 · 换接 UART-COM 后收发纯文本，不创建 MQTT 会话', async (t) => {
		const board = compileBindings(mqttSource(), { MQ1: { profile: comProfile, pins: { 1: '1', 2: '2', 3: '3', 4: '4' } } });
		board.pinSimulation = true;
		const { device, com, run } = await start(t, 'transparent', { board });
		assert.equal(device, undefined);
		assert.equal(run(590), 0);
		assert.ok(String.fromCharCode(...com.report().bytes).includes('22.50\r\n'));
		com.send([49, 13, 10]);
		assert.ok(run(640) > 3.5);
		com.send([48, 13, 10]);
		assert.equal(run(690), 0);
		assert.equal(com.report().errors, 0);
	});
}
