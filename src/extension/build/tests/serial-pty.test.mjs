import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import JSZip from 'jszip';
import WebSocket from 'ws';
import { compileBindings } from '../../src/bindings.ts';
import { defaults } from '../../src/circuit.ts';
import { ComPanel } from '../../src/com-panel.ts';
import { targets } from '../../src/firmware.ts';
import { comProfile } from '../../src/registry.ts';
import { createTimedRuntime } from '../../src/timed-runtime.ts';
import { mqttSource } from './mqtt-fixture.mjs';

// Only the editor's socket and message APIs are adapted. This opt-in test
// starts a loopback-only service and an independent OS serial client.
if (process.env.COSIM_TEST_INTEGRATED && process.env.COSIM_TEST_PTY === '1') {
	test('系统 PTY · 包内 C3 → UART1 → COM 面板 → 本机桥 → 独立串口程序双向控灯', { timeout: 15000 }, async (t) => {
		const { version } = JSON.parse(readFileSync('extension.json'));
		const zip = await JSZip.loadAsync(readFileSync(`build/dist/${process.env.COSIM_DEBUG === '1' ? 'debug/' : ''}local-simulide-cosim_v${version}.eext`), { checkCRC32: true });
		const asset = name => zip.file(`dist/${name}`).async('uint8array');
		const board = compileBindings(mqttSource(), { MQ1: { profile: comProfile, pins: { 1: '1', 2: '2', 3: '3', 4: '4' } } });
		board.pinSimulation = true;
		const image = targets.bind(board.mcu, 'serial', await asset('mqtt-text.bin'));
		const sim = await createTimedRuntime({ board, asset, image, electrical: defaults(), inputs: new Map() });
		const panel = new ComPanel();
		const prior = globalThis.eda;
		const children = [];
		let socket;
		t.after(() => {
			panel.disconnect();
			socket?.terminate();
			for (const child of children) child.kill();
			globalThis.eda = prior;
			sim.engine.stop();
			sim.cpu.free();
		});
		function python(...args) {
			const child = spawn('python3', ['-u', '-B', ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
			children.push(child);
			const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
			return { child, line: async () => (await lines.next()).value };
		}
		const service = python('../tools/serial-bridge/bridge.py', '--pty');
		assert.equal(await service.line(), 'URL ws://127.0.0.1:49623/serial');
		const port = (await service.line()).slice(5);
		assert.match(port, /^\/dev\/pts\/\d+$/);
		assert.equal(await service.line(), 'BAUD 115200');
		const token = (await service.line()).slice(6);
		let response;
		globalThis.eda = {
			sys_MessageBus: { publish: (_, value) => { response = value; } },
			sys_WebSocket: {
				register(id, url, receive, open) {
					assert.equal(url, 'ws://127.0.0.1:49623/serial');
					socket = new WebSocket(url);
					socket.binaryType = 'arraybuffer';
					socket.onopen = open;
					socket.onmessage = receive;
				},
				send: (_, value) => socket.send(value),
				close: () => socket.close(),
			},
		};
		const session = sim.engine.peripherals.terminals.get('MQ1').session;
		function command(action, extra = {}) {
			panel.receive({ slot: 0, action, session, ...extra }, ['MQ1'], board, sim, false);
			assert.ok(response && !response.error && !response.bridgeError);
			assert.ok(!JSON.stringify(response).includes(token));
			return response;
		}
		const peer = python('-c', `import serial,sys
with serial.Serial(sys.argv[1],115200,timeout=3) as port:
    print('ready')
    print(port.readline().decode('ascii').strip())
    for line in sys.stdin:
        port.write(line.strip().encode('ascii')+bytes([13,10]))
        port.flush()
        print('sent')
`, port);
		assert.equal(await peer.line(), 'ready');
		command('bridge', { token });
		async function until(done) {
			for (let i = 0; i < 200; i++) {
				if (done(command('poll')))
					return;
				await delay(10);
			}
			assert.fail('串口桥超时');
		}
		await until(state => state.bridge === 'connected');
		const run = (ms) => {
			const now = () => sim.cpu.cycles() / sim.cpu.cycles_per_us() / 1000;
			while (now() < ms) sim.engine.runInterval(sim, Math.min(500, (ms - now()) * 100), false);
			return sim.state.currents.get('LED1');
		};
		assert.equal(run(85), 0);
		assert.equal(await peer.line(), '22.50');
		for (const [index, cmd] of ['1', '0'].entries()) {
			peer.child.stdin.write(`${cmd}\n`);
			assert.equal(await peer.line(), 'sent');
			await until(() => sim.engine.peripherals.terminals.get('MQ1').queued);
			const ma = run(145 + index * 60);
			assert.ok(index === 0 ? ma > 3.5 && ma < 3.53 : ma === 0);
			t.diagnostic(JSON.stringify({ read: '22.50', cmd, ma }));
		}
		assert.equal(command('poll').errors, 0);
		assert.equal(command('disconnect').bridge, 'off');
	});
}
