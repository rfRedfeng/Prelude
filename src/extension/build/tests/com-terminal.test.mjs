import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ReadableStream, WritableStream } from 'node:stream/web';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../../iframe/com.html', import.meta.url), 'utf8');
const source = html.split('<script>')[1].split('</script>')[0].replace('const slot=0;', 'const slot=7;');
const submit = { preventDefault() {} };
const running = { ref: 'COM1', session: 'run1', running: true, paused: false, baud: 115200, pins: { rx: 'FROM_MCU', tx: 'TO_MCU' }, rxBytes: 0, txBytes: 0, errors: 0, bytes: [], start: 0, bridge: 'off' };

function port() {
	const writes = [];
	const events = {};
	let input;
	return {
		writes,
		openCalls: 0,
		closed: false,
		addEventListener(key, fn) { events[key] = fn; },
		removeEventListener(key) { delete events[key]; },
		unplug() { events.disconnect(); },
		readable: new ReadableStream({ start(controller) { input = controller; } }),
		send(bytes) { input.enqueue(Uint8Array.from(bytes)); },
		writable: new WritableStream({ write(bytes) { writes.push([...bytes]); } }),
		async open(options) {
			this.openCalls++;
			assert.equal(options.baudRate, 115200);
		},
		async close() {
			assert.ok(!this.readable.locked && !this.writable.locked);
			this.closed = true;
		},
	};
}

// Run the actual inline code with controlled telemetry and in-memory streams.
// No permissions, local sockets, serial devices or installed editor required.
function panel({ secure = true, allowed = true, choose } = {}) {
	const elements = Object.fromEntries(Array.from(html.matchAll(/ id="([^"]+)"/g), ([, id]) => [id, {
		dataset: {},
		value: '',
		checked: false,
		classList: { toggle() {} },
		setAttribute() {},
		removeAttribute() {},
		focus() {},
		replaceChildren(...nodes) { this.textContent = nodes.map(n => n.textContent).join(''); },
	}]));
	const events = {};
	const messages = [];
	let now = 10000;
	const device = port();
	function listen(key, fn) {
		events[key] = fn;
	}
	const document = {
		addEventListener: listen,
		featurePolicy: { allowsFeature: () => allowed },
		getElementById: id => elements[id],
		createElement: () => ({}),
		createTextNode: textContent => ({ textContent }),
	};
	const bus = {
		publish(topic, message) {
			assert.equal(topic, 'esp-cosim-control-v51');
			assert.equal(message.slot, 7);
			messages.push(structuredClone(message));
		},
		subscribe(topic, fn) {
			assert.equal(topic, 'esp-cosim-telemetry-v51-com-7');
			events.render = fn;
			return {
				cancel() { delete events.render; },
			};
		},
	};
	runInNewContext(source, {
		document,
		window: { isSecureContext: secure, addEventListener: listen },
		navigator: { serial: { requestPort: choose ?? (async () => device) } },
		eda: { sys_MessageBus: bus },
		TextEncoder,
		TextDecoder,
		Date: { now: () => now },
		installGrip() {},
		setInterval(fn, ms) {
			assert.ok(ms >= 100 && ms <= 200);
			events.poll = fn;
		},
		clearInterval() {},
	});
	assert.equal(messages.at(-1).action, 'poll');
	return {
		device,
		events,
		messages,
		ui: elements,
		advance(ms) {
			now += ms;
			events.poll();
		},
		reply(data = {}) { events.render({ ...running, ...data }); },
		accept(data = {}) { events.render({ ...running, nonce: messages.at(-1).nonce, ...data }); },
		connect() {
			elements.permit.checked = true;
			elements.permit.onchange();
			return elements.connect.onclick({ isTrusted: true });
		},
	};
}

test('COM 终端按运行状态保存参数及发送 UTF-8、换行和原始 HEX，校验按字节计', () => {
	const p = panel();
	const { ui, messages } = p;
	p.reply({ running: false, session: '' });
	ui.baud.value = '9600';
	ui.baud.onchange();
	ui.settings.onsubmit(submit);
	assert.equal(messages.at(-1).baud, 9600);
	p.accept({ running: false, session: '', baud: 9600 });
	assert.match(ui.notice.textContent, /保存/);
	p.reply();
	assert.equal(ui.save.disabled, true);
	ui.payload.value = '灯';
	ui.ending.value = 'crlf';
	ui.compose.onsubmit(submit);
	assert.deepEqual(messages.at(-1).bytes, [...new TextEncoder().encode('灯'), 13, 10]);
	assert.equal(messages.at(-1).session, running.session);
	p.accept();
	assert.match(ui.log.textContent, /灯/);
	ui.format.value = 'hex';
	ui.ending.value = '';
	ui.payload.value = '0041 ff';
	ui.compose.onsubmit(submit);
	assert.deepEqual(messages.at(-1).bytes, [0, 65, 255]);
	p.accept();
	const count = messages.length;
	for (const bad of ['0', 'A B', 'GG', '00'.repeat(1025)]) {
		ui.payload.value = bad;
		ui.compose.onsubmit(submit);
	}
	ui.format.value = 'text';
	ui.payload.value = '灯'.repeat(342);
	ui.compose.onsubmit(submit);
	ui.payload.value = '1';
	p.reply({ paused: true });
	ui.compose.onsubmit(submit);
	assert.equal(messages.length, count);
	assert.equal(ui.send.disabled, true);
});

test('COM 重叠回复只显示一次，分段 UTF-8 可恢复，清空显示不回退读取位置', () => {
	const p = panel();
	const { ui } = p;
	const bytes = [...new TextEncoder().encode('测试')];
	p.reply({ rxBytes: 6, bytes: bytes.slice(0, 4) });
	p.reply({ rxBytes: 6, start: 2, bytes: bytes.slice(2) });
	p.reply({ rxBytes: 6, bytes });
	assert.equal(ui.log.textContent, 'RX测试\n');
	ui.hexView.checked = true;
	ui.hexView.onchange();
	assert.match(ui.log.textContent, /E6 B5 8B E8 AF 95/);
	ui.clear.onclick();
	p.advance(125);
	assert.equal(p.messages.at(-1).after, 6);
	p.reply({ rxBytes: 6, bytes });
	assert.equal(ui.log.textContent, '');
});

test('本机桥连接码只随连接命令发送，桥接互斥，保留手动发送，关窗断开', async () => {
	const p = panel();
	const { ui, messages, device } = p;
	p.reply();
	const token = '0123456789abcdef'.repeat(2);
	ui.token.value = token.toUpperCase();
	ui.link.onsubmit(submit);
	assert.equal(messages.at(-1).action, 'poll');
	ui.token.value = token;
	ui.link.onsubmit(submit);
	assert.equal(ui.token.value, '');
	assert.equal(messages.at(-1).action, 'bridge');
	assert.equal(messages.at(-1).token, token);
	p.accept({ bridge: 'connecting' });
	p.reply({ bridge: 'connected' });
	assert.equal(ui.connect.disabled, true);
	await p.connect();
	assert.equal(device.openCalls, 0);
	ui.payload.value = 'A';
	ui.compose.onsubmit(submit);
	assert.equal(messages.at(-1).action, 'send');
	p.advance(125);
	p.events.pagehide();
	assert.equal(messages.at(-1).action, 'disconnect');
	assert.equal(messages.filter(m => 'token' in m).length, 1);
	assert.equal(p.events.render, undefined);
});

test('Web Serial 必须在宿主允许、显式授权且用户实际点击后选择端口', async () => {
	for (const options of [{ secure: false }, { allowed: false }]) {
		const p = panel(options);
		p.reply();
		await p.connect();
		assert.equal(p.device.openCalls, 0);
		assert.equal(p.ui.send.disabled, false);
	}
	const p = panel();
	p.reply();
	await p.ui.connect.onclick({ isTrusted: true });
	p.ui.permit.checked = true;
	await p.ui.connect.onclick({ isTrusted: false });
	assert.equal(p.device.openCalls, 0);
});

test('Web Serial 绑定后从同步回复的字节总数开始转发，不重放历史、重叠或重复数据', async () => {
	const p = panel();
	p.reply({ bytes: [10, 20], rxBytes: 2 });
	await p.connect();
	const sync = p.messages.at(-1);
	assert.ok(sync.nonce);
	p.reply({ start: 2, bytes: [30], rxBytes: 3 });
	p.reply({ nonce: sync.nonce, start: 2, bytes: [30], rxBytes: 4 });
	p.reply({ start: 2, bytes: [30, 40, 0, 255], rxBytes: 6 });
	p.reply({ start: 3, bytes: [40, 0, 255], rxBytes: 6 });
	await setImmediate();
	assert.deepEqual(p.device.writes, [[0, 255]]);
	assert.equal(p.ui.connectLocal.disabled, true);
	p.device.send(Array.from({ length: 1026 }, (_, i) => i));
	await setImmediate();
	assert.equal(p.messages.at(-1).bytes.length, 1024);
	p.accept({ start: 6, rxBytes: 6 });
	assert.deepEqual(p.messages.at(-1).bytes, [0, 1]);
	p.accept({ start: 6, rxBytes: 6 });
	p.reply({ start: 50, rxBytes: 51, bytes: [0xAA] });
	await setImmediate();
	assert.ok(p.device.closed);
	assert.deepEqual(p.device.writes, [[0, 255]]);
});

test('暂停、停机、替换会话、超时、拔出、关闭窗口均释放端口，恢复不自动重连', async () => {
	for (const stop of [
		p => p.reply({ paused: true }),
		p => p.reply({ running: false, session: '' }),
		p => p.reply({ session: 'run2' }),
		p => p.advance(3500),
		p => p.device.unplug(),
		p => p.events.pagehide(),
	]) {
		const p = panel();
		p.reply();
		await p.connect();
		p.accept();
		stop(p);
		await setImmediate();
		assert.ok(p.device.closed);
		if (p.events.render)
			p.reply({ session: 'run2', rxBytes: 1, bytes: [0xAA] });
		assert.equal(p.device.openCalls, 1);
		assert.equal(p.ui.permit.checked, false);
		assert.deepEqual(p.device.writes, []);
	}
});

test('端口选择期间会话切换，迟到的选择结果不会打开设备', async () => {
	let select;
	const promise = new Promise((resolve) => {
		select = resolve;
	});
	const p = panel({ choose: () => promise });
	p.reply();
	const opening = p.connect();
	p.reply({ session: 'run2' });
	select(p.device);
	await opening;
	assert.equal(p.device.openCalls, 0);
});
