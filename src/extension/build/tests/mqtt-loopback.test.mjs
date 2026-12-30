import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import JSZip from 'jszip';
import WebSocket from 'ws';
import { defaults } from '../../src/circuit.ts';
import { targets } from '../../src/firmware.ts';
import { configureMqtt } from '../../src/mqtt-panel.ts';
import { defaultMqttConfig } from '../../src/mqtt/config.ts';
import { edaMqttTransport, edaTcpMqttTransport } from '../../src/mqtt/transport.ts';
import { Recorder } from '../../src/signals/recorder.ts';
import { createTimedRuntime } from '../../src/timed-runtime.ts';
import { mqttThermal } from './mqtt-fixture.mjs';

// Explicit opt-in only. Use an isolated, local MQTT server without retained
// messages. The other client is independent of the plugin's packet codec.
const peerScript = `
import sys, paho.mqtt.client as mqtt
client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="cosim-lab-read", protocol=mqtt.MQTTv311)
client.on_subscribe = lambda *args: print("ready")
client.on_message = lambda c, u, m: print(m.topic, m.payload.decode())
client.connect("127.0.0.1", 51883)
client.subscribe([("lab/01/temperature", 0), ("lab/01/led/state", 0)])
client.loop_start()
for line in sys.stdin:
    client.publish("lab/01/led", line.strip(), qos=1).wait_for_publish(2)
client.disconnect()
client.loop_stop()
`;

if (process.env.COSIM_TEST_INTEGRATED && process.env.COSIM_TEST_MQTT_HOST === '1') {
	const urls = ['ws://127.0.0.1:58083/mqtt', 'mqtt://127.0.0.1:51883'];
	if (process.env.COSIM_TEST_MQTT_TLS === '1')
		urls.push('wss://127.0.0.1:58443/mqtt', 'mqtts://127.0.0.1:58883');
	for (const url of urls) {
		const scheme = url.split(':')[0];
		test(`本机独立客户端 · ${scheme} · 包内 C3 读传感器，上报和双向控灯`, { timeout: 15000 }, async (t) => {
			const prior = globalThis.eda;
			const children = [];
			let socket;
			let sim;
			t.after(() => {
				sim?.engine.stop();
				sim?.cpu.free();
				socket?.terminate();
				for (const child of children) child.kill();
				globalThis.eda = prior;
			});
			function python(...args) {
				const child = spawn('python3', ['-u', '-B', ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
				children.push(child);
				const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
				return { child, line: async () => (await lines.next()).value };
			}
			const peer = python('-c', peerScript);
			assert.equal(await peer.line(), 'ready');
			let bridgeCode;
			if (scheme.startsWith('mqtt')) {
				const bridge = python('../tools/mqtt-forward/forward.py', url);
				bridgeCode = (await bridge.line())?.split(' ')[1];
				assert.ok(/^[a-f0-9]{32}$/u.test(bridgeCode));
			}
			globalThis.eda = {
				sys_WebSocket: {
					register(id, address, cb, open, protocol) {
						socket = new WebSocket(address, protocol);
						socket.binaryType = 'arraybuffer';
						socket.onmessage = cb;
						socket.onopen = open;
						socket.onerror = () => {};
					},
					send: (_, data) => socket.send(data),
					close: () => socket.close(),
				},
			};
			const { version } = JSON.parse(readFileSync('extension.json'));
			const zip = await JSZip.loadAsync(readFileSync(`build/dist/${process.env.COSIM_DEBUG === '1' ? 'debug/' : ''}local-simulide-cosim_v${version}.eext`), { checkCRC32: true });
			const asset = name => zip.file(`dist/${name}`).async('uint8array');
			const board = mqttThermal();
			const binding = configureMqtt({ baud: 115200, config: { ...defaultMqttConfig(), url }, authorizedUrl: url, bridgeCode });
			const image = targets.bind(board.mcu, 'at', await asset('mqtt-at.bin'));
			sim = await createTimedRuntime({
				board,
				asset,
				image,
				electrical: defaults(),
				inputs: new Map(),
				mqtt: new Map([['MQ1', binding]]),
				mqttTransport: b => b.bridgeCode ? edaTcpMqttTransport(b.bridgeCode) : edaMqttTransport,
			});
			const { cpu, engine } = sim;
			const device = engine.peripherals.connectors.get('MQ1');
			const now = () => cpu.cycles() / cpu.cycles_per_us() / 1000;
			const recorder = new Recorder();
			sim.recorder = recorder;
			recorder.begin([{ channel: 'GND', net: 'GND' }, { channel: 'D0', net: board.gpio.get(4) }, { channel: 'D1', net: board.gpio.get(3) }, { channel: 'D2', net: board.gpio.get(7) }]);
			recorder.request(1500);
			function run(ms) {
				while (now() < ms) {
					const before = now();
					engine.runInterval(sim, Math.min(500, (ms - now()) * 100), false);
					assert.ok(now() > before);
				}
				return sim.state.currents.get('LED1');
			}
			async function until(predicate) {
				for (let i = 0; i < 400; i++) {
					if (predicate(device.report()))
						return;
					await delay(5);
				}
				assert.fail(JSON.stringify(device.report()));
			}
			await until(r => r.connected);
			assert.equal(run(60), 0);
			await until(r => r.events.some(e => e.type === 'sub'));
			assert.equal(run(610), 0);
			assert.equal(await peer.line(), 'lab/01/temperature 22.50');
			const currents = [0];
			for (const [index, bit] of ['1', '0'].entries()) {
				peer.child.stdin.write(`${bit}\n`);
				await until(r => r.events.some(e => e.type === 'recv' && e.payload === bit));
				const ma = run(675 + index * 75);
				currents.push(ma);
				assert.ok(index === 0 ? ma > 3.50 && ma < 3.53 : ma === 0);
				assert.equal(await peer.line(), `lab/01/led/state ${bit}`);
			}
			sim.sensor.environment.configure(750000, sim.sensor.inputs.map(i => ({ ...i, value: i.name === 'temperature' ? 31.5 : i.value })));
			assert.equal(run(1150), 0);
			assert.equal(await peer.line(), 'lab/01/temperature 31.50');
			assert.equal(device.report().errors, 0);
			recorder.stop();
			const { id, count } = recorder.status(false).segment;
			assert.ok(count > 2000);
			if (process.env.COSIM_CAPTURE_DIR) {
				for (const fmt of ['csv', 'vcd']) {
					const file = join(process.env.COSIM_CAPTURE_DIR, `uart-${scheme}.${fmt}`);
					writeFileSync(file, await recorder.export(id, fmt, 1.65).text());
				}
			}
			t.diagnostic(JSON.stringify({ readings: [22.50, 31.50], currents, count }));
		});
	}
}
