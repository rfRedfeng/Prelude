import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setImmediate as turn } from 'node:timers/promises';

// Inject a private navigator. These tests never enumerate or open host ports.
const source = readFileSync(new URL('../../iframe/pid-serial.js', import.meta.url), 'utf8');
const create = new Function('navigator', 'globalThis', source + '\nreturn PidSerial');
const values = { kp: -0.5, ki: 0.001, kd: 1e-8, target: 27 };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const text = { format: 'text', eol: 'crlf' };
const ack = (seq, data = values) => JSON.stringify({ seq, ok: true, ...data }) + '\r\n';

function fixture(t) {
	const port = new EventTarget();
	const log = [], sent = [];
	let incoming;
	port.readable = new ReadableStream({ start(controller) { incoming = controller; } });
	port.writable = new WritableStream({
		write(buffer) {
			const line = decoder.decode(buffer);
			sent.push(line);
			return port.respond?.(line);
		},
	});
	port.open = async settings => { port.settings = settings; };
	port.close = async () => {
		port.closed = true;
		port.leaked = port.readable.locked || port.writable.locked;
	};
	let choices = 0;
	const serial = { requestPort() { choices++; return Promise.resolve(port); } };
	const navigator = { serial };
	const PidSerial = create(navigator, { navigator });
	const link = new PidSerial(event => log.push(event));
	t.after(async () => {
		await link.close();
		assert.ok(!port.leaked);
		assert.equal(port.readable.locked, false);
		assert.equal(port.writable.locked, false);
	});
	return {
		port, link, sent, log, navigator, incoming,
		choices: () => choices,
		emit: s => incoming.enqueue(typeof s === 'string' ? encoder.encode(s) : s),
	};
}

test('PID 串口 · 仅手选连接，8N1，预览不占序号，写入后读回，回显不能充当回执', async t => {
	const { port, link, sent, emit, log, choices } = fixture(t);
	const preview = link.preview('write', values);
	const { seq } = JSON.parse(preview);
	assert.ok(Number.isInteger(seq) && seq > 0);
	assert.equal(preview, JSON.stringify({ op: 'write', seq, ...values }) + '\n');
	await assert.rejects(link.send('read'), /先选择/);
	await assert.rejects(link.connect(0), /波特率/);
	assert.equal(choices(), 0);
	const open = link.connect(115200);
	assert.equal(choices(), 1);
	await open;
	await assert.rejects(link.connect(9600), /先断开/);
	assert.deepEqual(port.settings, { baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
	const request = link.send('write', values);
	assert.ok(link.pending);
	await assert.rejects(link.send('write', values), /重复/);
	await turn();
	assert.deepEqual(sent, [preview]);
	emit(preview + 'boot\n' + ack(seq + 1) + ack(seq, {}).trim());
	await turn();
	assert.equal(log.at(-1).state, 'sent');
	assert.ok(link.pending);
	emit('\r\n');
	assert.equal(await request, undefined);
	assert.equal(link.pending, false);
	assert.equal(log.at(-1).state, 'confirmed');
	assert.ok(!('values' in log.at(-1)));
	const read = link.send('read');
	await turn();
	assert.deepEqual(JSON.parse(sent[1]), { op: 'read', seq: seq + 1 });
	emit(ack(seq) + ack(seq + 1).slice(0, 4));
	emit(ack(seq + 1).slice(4));
	assert.deepEqual(await read, values);
	assert.deepEqual(log.at(-1).values, values);
	await link.close();
	assert.equal(port.closed, true);
	assert.equal(link.connected, false);
});

test('PID 串口 · 文本自定义标点与参数顺序、回显、拒绝和主动查询', async t => {
	const { link, port, sent, log, emit } = fixture(t);
	const config = { ...text, write: '[set] {seq},{target},{ki},{kd},{kp}', read: '?{seq}',
		ack: '[ok]({seq})+{kp},{ki},{kd},{target}' };
	await link.connect(9600);
	const { seq } = JSON.parse(link.preview('read'));
	port.respond = line => {
		emit(line);
		emit('[ok](' + seq + ')+-0.5,0.001,1e-8,27\r\n');
	};
	assert.deepEqual(await link.send('write', values, config), values);
	assert.deepEqual(sent, ['[set] ' + seq + ',27,0.001,1e-8,-0.5\r\n']);
	assert.deepEqual(log.slice(-2).map(e => e.state), ['sent', 'confirmed']);
	port.respond = () => emit('ERR ' + (seq + 1) + ' 接口忙\n');
	await assert.rejects(link.send('read', {}, config), /设备拒绝.*接口忙/);
	assert.equal(sent[1], '?' + (seq + 1) + '\r\n');
	assert.equal(log.at(-1).state, 'rejected');
	assert.ok(!('values' in log.at(-1)));
	port.respond = () => emit('OK ' + (seq + 2) + '\n');
	assert.equal(await link.send('write', values, { ...text, ack: 'OK {seq}' }), undefined);
});

test('PID 串口 · 协议或参数不合法时不发出任何字节', async t => {
	const { link, sent } = fixture(t);
	await link.connect(57600);
	for (const invalid of [{ kp: '2' }, { ki: Infinity }, { kd: NaN }, { target: null }])
		await assert.rejects(link.send('write', { ...values, ...invalid }), /有效/);
	for (const invalid of [{ timeout: 0 }, { timeout: 30001 }, { format: 'raw' }, { eol: 'invalid' },
		{ write: 'SET {seq}\n{kp} {ki} {kd} {target}' }, { write: '{seq}' }, { ack: 'OK {seq} {kp}' },
		{ ack: 'OK' }, { ack: '{seq}{kp}{ki}{kd}{target}' }, { ack: 'OK {seq} {freq}' }, { ack: 'OK {seq} {seq}' },
		{ ack: 'X'.repeat(256) + '{seq}' }, { ack: 'PID {seq} {kp} {ki} {kd} {target}' }])
		await assert.rejects(link.send('write', values, { ...text, ...invalid }));
	await assert.rejects(link.send('read', {}, { ...text, ack: 'OK {seq}' }), /四个参数/);
	await assert.rejects(link.send('read', {}, { ...text, read: 'GET {seq} {kp}' }), /读命令/);
	assert.equal(link.pending, false);
	assert.equal(sent.length, 0);
});

test('PID 串口 · 超时不重发，旧序号、跨请求半行与迟到回执均不回填', async t => {
	const { link, sent, log, emit } = fixture(t);
	await link.connect(115200);
	const { seq } = JSON.parse(link.preview('read'));
	await assert.rejects(link.send('write', values, { timeout: 100 }), /超时/);
	assert.equal(log.at(-1).state, 'timeout');
	emit(ack(seq) + ack(seq + 1).slice(0, 4));
	await turn();
	assert.equal(log.at(-1).state, 'late');
	assert.equal(sent.length, 1);
	const pending = link.send('read');
	await turn();
	emit(ack(seq + 1).slice(4) + ack(seq));
	await turn();
	assert.ok(link.pending);
	emit(ack(seq + 1, { ...values, kp: 5 }));
	assert.equal((await pending).kp, 5);
	assert.equal(log.filter(e => e.values).length, 1);
	assert.equal(sent.length, 2);
});

test('PID 串口 · 丢弃超长行和坏编码，缺字段、非有限值、非布尔确认均不会写入结果', async t => {
	const { link, emit, log } = fixture(t);
	await link.connect(115200);
	const { seq } = JSON.parse(link.preview('read'));
	const pending = link.send('read');
	emit(' '.repeat(100000) + ack(seq));
	emit(new Uint8Array([0xff]));
	emit(ack(seq) + ack(seq).replace('true', '"true"'));
	await turn();
	assert.ok(link.pending);
	emit(ack(seq, { ki: 2 }));
	await assert.rejects(pending, /缺少/);
	const write = link.send('write', values);
	emit(ack(seq + 1).replace('-0.5', '1e309'));
	await assert.rejects(write, /有效参数/);
	const read = link.send('read');
	emit(JSON.stringify({ seq: seq + 2, ok: false, error: '越界' }) + '\n');
	await assert.rejects(read, /设备拒绝.*越界/);
	assert.equal(log.filter(e => e.values).length, 0);
});

test('PID 串口 · 权限不足与取消选择不打开端口，关闭时丢弃迟到的选择', async t => {
	const { link, port, navigator } = fixture(t);
	const serial = navigator.serial;
	navigator.serial = null;
	await assert.rejects(link.connect(115200), /不支持/);
	navigator.serial = serial;
	serial.requestPort = async () => { throw new DOMException('Denied', 'SecurityError'); };
	await assert.rejects(link.connect(115200), /拒绝/);
	serial.requestPort = async () => { throw new DOMException('Cancel', 'NotFoundError'); };
	await assert.rejects(link.connect(115200), /取消/);
	const choosing = Promise.withResolvers();
	serial.requestPort = () => choosing.promise;
	const connecting = link.connect(115200);
	await link.close();
	choosing.resolve(port);
	await assert.rejects(connecting, /取消/);
	assert.equal(port.settings, undefined);
	assert.ok(!link.connected);
});

test('PID 串口 · 打开中关闭不会取得流锁或启动接收循环', async t => {
	const { link, port, log } = fixture(t);
	const opening = Promise.withResolvers();
	port.open = () => opening.promise;
	const cancelled = assert.rejects(link.connect(115200), /取消/);
	await turn();
	const closing = link.close();
	await assert.rejects(link.connect(115200), /等待释放/);
	opening.resolve();
	await Promise.all([cancelled, closing]);
	assert.ok(port.closed && !link.connected);
	assert.ok(!log.some(event => event.state === 'connected'));
});

test('PID 串口 · 写入阻塞时超时断开，提前到达的回显无法确认', { timeout: 2000 }, async t => {
	const { link, port, log, sent, emit } = fixture(t);
	const writing = Promise.withResolvers();
	port.respond = line => {
		emit(ack(JSON.parse(line).seq));
		return writing.promise;
	};
	await link.connect(115200);
	try {
		await assert.rejects(link.send('write', values, { timeout: 100 }), /超时/);
		assert.ok(!link.connected && !link.pending);
		await link.close();
		assert.ok(port.closed && !port.writable.locked && !port.readable.locked);
	}
	finally { writing.resolve(); }
	assert.ok(port.closed && !log.some(e => e.values));
	assert.equal(sent.length, 1);
});

for (const fault of ['拔出', '读取异常', '写入失败', '关闭']) {
	test('PID 串口 · 在途请求遇到' + fault + '时失效并释放两把锁', async t => {
		const { link, port, incoming, log } = fixture(t);
		await link.connect(115200);
		if (fault === '写入失败') port.respond = async () => { throw Error('IO'); };
		const failed = assert.rejects(link.send('write', values), /断开|异常|失败/);
		await turn();
		if (fault === '拔出') port.dispatchEvent(new Event('disconnect'));
		if (fault === '读取异常') incoming.error(Error('IO'));
		if (fault === '关闭') await link.close();
		await failed;
		await link.close();
		assert.equal(link.connected, false);
		assert.equal(link.pending, false);
		assert.equal(port.closed, true);
		assert.equal(log.at(-1).state, 'disconnected');
		assert.equal(log.filter(e => e.values).length, 0);
	});
}

if (process.platform === 'linux') {
	test('PID 串口 · Linux 新建 PTY 双向回环，设备限幅后写入并主动读回', { timeout: 6000 }, async t => {
		// Both ends are created here. No serial bridge, device path or
		// network socket is accessed, even on hosts with real hardware.
		const peer = spawn('python3', ['-u', '-B', '-c', `
import json, os, sys, tty
master, slave = os.openpty()
tty.setraw(slave)
with os.fdopen(master, 'r+b', buffering=0) as device, os.fdopen(slave, 'r+b', buffering=0) as host:
    current = {}
    for command in sys.stdin.buffer:
        host.write(command)
        request = json.loads(device.readline())
        if request['op'] == 'write':
            current = {k:request[k] for k in ['kp','ki','kd','target']}
            current['target'] = min(25, current['target'])
        device.write((json.dumps(dict(current, seq=request['seq'], ok=True)) + chr(10)).encode())
        sys.stdout.buffer.write(host.readline())
`], { stdio: ['pipe', 'pipe', 'inherit'] });
		t.after(() => peer.kill());
		const { link, port, emit, sent } = fixture(t);
		peer.stdout.on('data', emit);
		port.respond = line => new Promise((resolve, reject) =>
			peer.stdin.write(line, e => e ? reject(e) : resolve()));
		await link.connect(115200);
		const expected = { ...values, target: 25 };
		assert.deepEqual(await link.send('write', values), expected);
		assert.deepEqual(await link.send('read'), expected);
		assert.equal(sent.length, 2);
	});
}
