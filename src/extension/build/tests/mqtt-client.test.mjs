import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { inspect } from 'node:util';
import { mqttExample } from '../../src/firmware-examples.ts';
import { defaultMqttConfig, MqttBridge, mqttEndpoint, validateMqttConfig } from '../../src/mqtt/index.ts';
import { edaMqttTransport, edaTcpMqttTransport } from '../../src/mqtt/transport.ts';

import { OfflineBroker } from './mqtt-broker.mjs';

const generic = { ...mqttExample.fields, provider: 'generic', url: 'wss://broker.invalid:8084/mqtt', username: 'test' };
const secret = 'test-only-credential';
const subscribe = 'AT+MQTTSUB=0,"lab/01/led",0';
const publish = 'AT+MQTTPUB=0,"lab/01/temperature","26.5",0,0';

function setup(t, options = {}, transport) {
	const config = { ...defaultMqttConfig(), ...options };
	const events = [];
	const serial = [];
	const bridge = new MqttBridge(config, {
		serial: line => serial.push(line),
		event: item => events.push(item),
	}, transport);
	t.after(() => bridge.stop());
	return { bridge, events, serial, config };
}

// Independent peer. Parse the actual byte stream with Buffer, without using
// the client's codec or any OS socket. Never connect to example endpoints.
function peer(t, options = generic) {
	const writes = [];
	const sockets = [];
	const setupResult = setup(t, options, (url, callbacks) => {
		sockets.push({ url, ...callbacks });
		callbacks.open();
		return {
			send: bytes => writes.push(Buffer.from(bytes)),
			close: () => sockets.at(-1).closed = true,
		};
	});
	const { bridge, config } = setupResult;
	function start(password = secret) {
		bridge.start({ authorizedUrl: config.url, secret: password });
		assert.equal(sockets.at(-1).url, config.url);
		return sockets.at(-1);
	}
	return { ...setupResult, writes, sockets, start };
}

function readPacket(bytes, header) {
	assert.equal(bytes[0], header);
	let cursor = 1;
	let count = 0;
	let multiplier = 1;
	do {
		count += (bytes[cursor] & 127) * multiplier;
		multiplier *= 128;
	} while (bytes[cursor++] & 128);
	assert.equal(count, bytes.length - cursor);
	function word() {
		cursor += 2;
		return bytes.readUInt16BE(cursor - 2);
	}
	function text() {
		const size = word();
		cursor += size;
		return bytes.toString('utf8', cursor - size, cursor);
	}
	return { word, text, rest: () => bytes.subarray(cursor) };
}

function readLogin(packet) {
	const data = readPacket(packet, 0x10);
	assert.equal(data.text(), 'MQTT');
	assert.equal(data.word(), 0x04C2);
	assert.equal(data.word(), 60);
	const login = [data.text(), data.text(), data.text()];
	assert.equal(data.rest().length, 0);
	return login;
}

function suback(packet, topic, qos = 0, reject = false) {
	const data = readPacket(packet, 0x82);
	const id = data.word();
	assert.ok(id > 0);
	assert.equal(data.text(), topic);
	assert.deepEqual([...data.rest()], [qos]);
	return Buffer.from([0x90, 3, id >> 8, id, reject ? 128 : qos]);
}

function message(topic, payload, id = 0) {
	const name = Buffer.from(topic);
	const body = Buffer.concat([
		Buffer.from([name.length >> 8, name.length]),
		name,
		Buffer.from(id ? [id >> 8, id] : []),
		Buffer.from(payload),
	]);
	assert.ok(body.length < 16384);
	const size = body.length < 128 ? [body.length] : [body.length % 128 + 128, body.length >> 7];
	return Buffer.concat([Buffer.from([id ? 0x32 : 0x30, ...size]), body]);
}

const connack = Buffer.from([0x20, 2, 0, 0]);

function lab(t, options = {}) {
	const broker = new OfflineBroker();
	const setupResult = setup(t, { ...mqttExample.fields, url: 'ws://192.168.1.80:8083/mqtt', ...options }, broker.transport);
	const { config, bridge } = setupResult;
	const start = () => bridge.start({ authorizedUrl: config.url });
	const deliver = (payload, topic = config.downTopic) => broker.deliver(topic, new TextEncoder().encode(payload));
	start();
	return { ...setupResult, deliver, start };
}

test('默认通用 MQTT 预留空地址，不创建连接或内置服务器，固件不能自行授权', (t) => {
	let calls = 0;
	const { config, bridge, events, serial } = setup(t, {}, () => calls++);
	assert.equal(config.provider, 'generic');
	assert.equal(config.url, '');
	bridge.start({ authorizedUrl: '' });
	assert.equal(events.at(-1).connected, false);
	bridge.receive('AT+MQTTCONN=0');
	bridge.receive(publish);
	assert.deepEqual(serial, ['ERROR\r\n', 'ERROR\r\n']);
	assert.equal(calls, 0);
	assert.equal(bridge.inject, undefined);
});

test('局域网 WS 仅允许私有 IPv4 和指定本机地址，必须精确授权，AT 报告 scheme 6', (t) => {
	const config = defaultMqttConfig();
	for (const host of ['localhost', '127.0.0.1', '192.168.10.9', '172.16.0.1', '172.31.255.254', '10.1.2.3'])
		validateMqttConfig({ ...config, url: `ws://${host}:8083/mqtt` });
	for (const host of ['broker.invalid', '192.168.0.1.test', '172.15.0.1', '172.32.0.1', '192.169.0.1', '127.0.0.2', '10.0.0.256', '010.1.2.3', '10.0.0.1@other.invalid', '127.0.0.1#', '127.1', '2130706433', '0x7f000001', '169.254.1.1', '[::1]'])
		assert.throws(() => validateMqttConfig({ ...config, url: `ws://${host}/mqtt` }));
	const { start, bridge, sockets, serial } = peer(t, { ...generic, url: 'ws://localhost/mqtt' });
	bridge.start({ authorizedUrl: 'ws://127.0.0.1/mqtt' });
	bridge.start({ authorizedUrl: 'wss://localhost/mqtt' });
	assert.equal(sockets.length, 0);
	start().data(connack);
	bridge.receive('AT+MQTTCONN?');
	assert.equal(serial.at(-2), '+MQTTCONN:0,5,6,"localhost",80,"/mqtt",0\r\n');
});

test('局域网 AT 从串口上报温度，订阅后接收控制，只按固件回报发布状态', (t) => {
	const { bridge, events, serial, start, deliver } = lab(t);
	assert.deepEqual(serial, ['+MQTTCONNECTED:0,6,"192.168.1.80",8083,"/mqtt",0\r\n']);
	deliver('1');
	assert.equal(serial.length, 1);
	bridge.receive(subscribe);
	bridge.receive(publish);
	assert.deepEqual(serial.slice(1), ['OK\r\n', 'OK\r\n']);
	assert.equal(events.at(-1).payload, '26.5');
	assert.equal(events.at(-1).topic, 'lab/01/temperature');
	deliver('1');
	assert.equal(serial.at(-1), '+MQTTSUBRECV:0,"lab/01/led",1,1\r\n');
	assert.equal(events.at(-1).type, 'recv');
	assert.equal(events.filter(ev => ev.type === 'pub').length, 1);
	bridge.receive('AT+MQTTPUB=0,"lab/01/led/state","1",0,0');
	assert.equal(events.at(-1).topic, 'lab/01/led/state');
	assert.equal(events.at(-1).payload, '1');
	bridge.stop();
	assert.equal(events.at(-1).connected, false);
	start();
	deliver('0');
	assert.match(serial.at(-1), /^\+MQTTCONNECTED/u);
});

test('保留消息、UTF-8 长度、转义字符串、QoS 1 和多实例隔离', (t) => {
	const { bridge, serial, events, deliver } = lab(t);
	const other = lab(t);
	bridge.receive('AT+MQTTPUB=0,"room/switch","{\\"x\\":1\\,\\"y\\":\\"灯\\"}",1,1');
	assert.equal(events.at(-1).payload, '{"x":1,"y":"灯"}');
	const sub = 'AT+MQTTSUB=0,"room/switch",1';
	other.bridge.receive(sub);
	assert.equal(other.serial.at(-1), 'OK\r\n');
	bridge.receive(sub);
	assert.equal(serial.at(-1), '+MQTTSUBRECV:0,"room/switch",17,{"x":1,"y":"灯"}\r\n');
	const long = '温度'.repeat(60);
	deliver(long, 'room/switch');
	assert.equal(serial.at(-1), `+MQTTSUBRECV:0,"room/switch",360,${long}\r\n`);
});

test('按行映射只接受配置键、十进制温度和明确的 0/1 开关，不会把串口日志上报', (t) => {
	const { bridge, events, serial, deliver } = lab(t, { mode: 'mapping', qos: 1 });
	assert.equal(events.at(-1).type, 'sub');
	for (const invalid of ['T=', 'T=NaN', 'T=1e999', 'T=2\r\nLED=1', 'LOG T=25', 'LED=2', publish])
		bridge.receive(invalid);
	for (const invalid of ['1', '{', '{"led":2}', '{"led":true}', '{"other":1}'])
		deliver(invalid);
	assert.deepEqual(serial, []);
	assert.equal(events.filter(ev => ev.type === 'pub').length, 0);
	bridge.receive('T=-5.25');
	assert.equal(events.at(-1).payload, '{"temperature":-5.25}');
	deliver('{"led":1}');
	assert.deepEqual(serial, ['LED=1\r\n']);
	bridge.receive('LED=1');
	assert.equal(events.at(-1).topic, 'lab/01/led/state');
	assert.equal(events.at(-1).payload, '{"led":1}');
});

test('无有效 WSS 授权时不调用网络，不回显固件口令，不允许 AT 擅自更换端点', (t) => {
	const { bridge, serial, events, sockets, config } = peer(t);
	bridge.start();
	bridge.start({ authorizedUrl: `${config.url}/other`, secret });
	bridge.receive(`AT+MQTTUSERCFG=0,1,"abc","me","${secret}",0,0,""`);
	bridge.receive('AT+MQTTCONN=0,"bad.invalid",1883,0');
	bridge.receive(subscribe);
	assert.deepEqual(serial, ['ERROR\r\n', 'ERROR\r\n', 'ERROR\r\n']);
	assert.equal(sockets.length, 0);
	assert.equal(JSON.stringify(events).includes(secret), false);
	for (const url of ['ws://example.invalid', 'wss://user:pass@host/', 'wss://host?a=b', 'wss://host/#a', 'wss://host:0/', 'wss://host/../x'])
		assert.throws(() => validateMqttConfig({ ...config, url }));
	for (const value of [{ qos: 2 }, { upTopic: 'foo/+' }, { downTopic: '#' }, { upKey: 'T=', mode: 'mapping' }])
		assert.throws(() => validateMqttConfig({ ...config, ...value }));
});

test('无效 AT 不会发出半帧；订阅数、载荷长度及下行换行均受限', (t) => {
	const { bridge, events, serial, deliver } = lab(t);
	for (const line of [`${publish}\r\n${publish}`, 'AT+MQTTSUB=1,"extra",1', 'AT+MQTTSUB=0,"#",1', 'AT+MQTTPUB=0,"a","b",2,0', 'AT+MQTTPUB=0,"a","oops",0', `AT+MQTTPUB=0,"a","${'a'.repeat(1024)}",0,0`, `AT+MQTTUSERCFG="${secret}"`, 'AT+MQTTCONN=0,"bad.invalid",1883,0']) {
		bridge.receive(line);
		assert.equal(serial.at(-1), 'ERROR\r\n');
	}
	assert.equal(events.some(ev => ev.type === 'pub'), false);
	assert.equal(JSON.stringify(events).includes(secret), false);
	for (let i = 0; i < 11; i++)
		bridge.receive(`AT+MQTTSUB=0,"test/${i}",0`);
	assert.equal(events.filter(ev => ev.type === 'sub').length, 10);
	assert.equal(serial.at(-1), 'ERROR\r\n');
	deliver('a\r\nb', 'test/0');
	deliver('b'.repeat(1025), 'test/0');
	assert.equal(events.some(ev => ev.type === 'recv'), false);
});

test('外部通用模式经独立内存对端核验 CONNECT、分片 SUBACK、粘连下行及双向 QoS 1', (t) => {
	const { start, config, writes, bridge, serial, events } = peer(t);
	const socket = start();
	assert.deepEqual(readLogin(writes.shift()), [config.clientId, config.username, secret]);
	bridge.receive(subscribe);
	assert.deepEqual(serial, ['ERROR\r\n']);
	socket.data(connack);
	assert.equal(serial.at(-1), '+MQTTCONNECTED:0,8,"broker.invalid",8084,"/mqtt",0\r\n');
	bridge.receive('AT+MQTTSUB=0,"lab/01/led",1');
	const ack = suback(writes.shift(), config.downTopic, 1);
	socket.data(message(config.downTopic, '1'));
	socket.data(ack.subarray(0, 2));
	assert.equal(serial.length, 2);
	const long = '开'.repeat(90);
	const bytes = Buffer.concat([ack.subarray(2), message('other', '1'), message(config.downTopic, long, 0x1234), message(config.downTopic, '0')]);
	socket.data(bytes.subarray(0, 18));
	socket.data(bytes.subarray(18, 36));
	socket.data(bytes.subarray(36));
	assert.deepEqual(serial.slice(2), ['OK\r\n', '+MQTTSUBRECV:0,"lab/01/led",1,1\r\n', `+MQTTSUBRECV:0,"lab/01/led",270,${long}\r\n`, '+MQTTSUBRECV:0,"lab/01/led",1,0\r\n']);
	assert.deepEqual([...writes.shift()], [0x40, 2, 0x12, 0x34]);
	bridge.receive('AT+MQTTPUB=0,"lab/01/temperature","18",1,1');
	const published = readPacket(writes.shift(), 0x33);
	assert.equal(published.text(), config.upTopic);
	const id = published.word();
	assert.equal(published.rest().toString(), '18');
	assert.equal(events.some(ev => ev.type === 'pub'), false);
	socket.data(Buffer.from([0x40, 2, id >> 8, id]));
	assert.equal(serial.at(-1), 'OK\r\n');
	assert.equal(events.at(-1).type, 'pub');
	bridge.stop();
	assert.deepEqual([...writes.shift()], [0xE0, 0]);
	assert.equal(socket.closed, true);
	assert.equal(JSON.stringify({ events, serial, config }).includes(secret), false);
});

test('拒绝登录、订阅失败、丢失连接、旧连接回包、畸形长度均不会伪造订阅或成功', (t) => {
	const { start, events, serial, writes, config, bridge } = peer(t);
	const refused = start();
	refused.data(Buffer.from([0x20, 2, 0, 4]));
	assert.match(events.at(-1).text, /密码/u);
	assert.equal(refused.closed, true);
	assert.deepEqual(serial, []);
	const socket = start();
	socket.data(connack);
	bridge.receive(subscribe);
	socket.data(message(config.downTopic, '1'));
	socket.data(suback(writes.at(-1), config.downTopic, 0, true));
	socket.data(message(config.downTopic, '0'));
	assert.equal(serial.at(-1), 'ERROR\r\n');
	socket.close();
	assert.equal(serial.at(-1), '+MQTTDISCONNECTED:0\r\n');
	const replacement = start();
	replacement.data(connack);
	bridge.receive(subscribe);
	replacement.data(suback(writes.at(-1), config.downTopic));
	socket.data(message(config.downTopic, '1'));
	socket.close();
	assert.equal(serial.at(-1), 'OK\r\n');
	replacement.data(Buffer.from([0x30, 0x80, 0x80, 0x80, 0x80]));
	assert.equal(serial.at(-1), '+MQTTDISCONNECTED:0\r\n');
	assert.match(events.at(-1).text, /长度/u);
});

test('透明串口按整行透传，直接订阅下行，拒绝空行、二进制、注入换行及过长内容', (t) => {
	const { bridge, events, serial, config, deliver } = lab(t, { mode: 'transparent' });
	assert.equal(events.at(-1).topic, config.downTopic);
	for (const value of ['AT+MQTTCLEAN=0', '原样  \t JSON ', '温度 '.repeat(140)]) {
		bridge.receive(value);
		assert.equal(events.at(-1).payload, value);
		assert.equal(events.at(-1).topic, config.upTopic);
		deliver(value);
		assert.equal(serial.at(-1), `${value}\r\n`);
	}
	for (const value of ['', 'LED=1\r', '1\n2', 'A\0B', '温'.repeat(342)]) {
		bridge.receive(value);
		assert.equal(events.at(-1).type, 'error');
		deliver(value);
		assert.equal(events.at(-1).type, 'error');
	}
	assert.equal(serial.length, 3);
});

test('AT 查询、关闭、重新连接仅使用当前运行授权，停机立即清除授权', (t) => {
	const { start, bridge, config, serial, writes, sockets } = peer(t);
	const socket = start();
	socket.data(connack);
	bridge.receive('AT+MQTTCONN?');
	assert.deepEqual(serial.slice(-2), ['+MQTTCONN:0,5,8,"broker.invalid",8084,"/mqtt",0\r\n', 'OK\r\n']);
	bridge.receive(subscribe);
	socket.data(suback(writes.at(-1), config.downTopic));
	bridge.receive('AT+MQTTCONN?');
	assert.match(serial.at(-2), /^\+MQTTCONN:0,6,/u);
	bridge.receive('AT+MQTTCLEAN=0');
	assert.equal(socket.closed, true);
	assert.deepEqual([...writes.at(-1)], [0xE0, 0]);
	assert.deepEqual(serial.slice(-2), ['OK\r\n', '+MQTTDISCONNECTED:0\r\n']);
	bridge.receive('AT+MQTTCONN?');
	assert.match(serial.at(-2), /^\+MQTTCONN:0,3,/u);
	bridge.receive('AT+MQTTCONN=0,"other.invalid",443,0');
	assert.equal(serial.at(-1), 'ERROR\r\n');
	assert.equal(sockets.length, 1);
	bridge.receive('AT+MQTTCONN=0');
	assert.equal(sockets.length, 2);
	assert.equal(sockets.at(-1).url, generic.url);
	assert.deepEqual(readLogin(writes.at(-1)), [config.clientId, config.username, secret]);
	sockets.at(-1).data(connack);
	assert.match(serial.at(-2), /^\+MQTTCONNECTED:0,/u);
	assert.equal(serial.at(-1), 'OK\r\n');
	sockets.at(-1).data(message(config.downTopic, '1'));
	assert.equal(serial.at(-1), 'OK\r\n');
	assert.equal(inspect(bridge, { depth: 6 }).includes(secret), false);
	bridge.stop();
	bridge.receive('AT+MQTTCONN=0');
	assert.equal(serial.at(-1), 'ERROR\r\n');
	assert.equal(sockets.length, 2);
});

test('联网按真实时间等待心跳、登录与操作确认，拒绝超时回包', (t) => {
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
	const { start, writes, events, bridge } = peer(t);
	const login = start();
	t.mock.timers.tick(16000);
	assert.match(events.at(-1).text, /登录超时/u);
	login.data(connack);
	assert.equal(events.at(-1).connected, false);
	const first = start();
	first.data(connack);
	bridge.receive(subscribe);
	t.mock.timers.tick(16000);
	assert.match(events.at(-1).text, /确认超时/u);
	const second = start();
	second.data(connack);
	t.mock.timers.tick(45000);
	assert.deepEqual([...writes.at(-1)], [0xC0, 0]);
	second.data(Buffer.from([0xD0, 0]));
	t.mock.timers.tick(45000);
	assert.equal(events.at(-1).connected, true);
	t.mock.timers.tick(16000);
	assert.match(events.at(-1).text, /心跳超时/u);
	assert.equal(second.closed, true);
});

test('SDK 适配使用 mqtt 子协议，串行读取 Blob、ArrayBuffer 和带偏移的视图，停机关闭宿主连接', async (t) => {
	const old = globalThis.eda;
	t.after(() => {
		globalThis.eda = old;
	});
	const writes = [];
	let registration;
	let closed;
	globalThis.eda = {
		sys_WebSocket: {
			register: (id, url, data, open, protocol) => {
				registration = { id, url, data, open, protocol };
			},
			send: (id, bytes) => writes.push({ id, bytes: Buffer.from(bytes) }),
			close: id => closed = id,
		},
	};
	const { bridge, config, serial } = setup(t, generic, edaMqttTransport);
	bridge.start({ authorizedUrl: config.url, secret });
	assert.equal(registration.protocol, 'mqtt');
	assert.equal(registration.url, config.url);
	assert.equal(writes.length, 0);
	registration.open();
	assert.equal(writes.at(-1).id, registration.id);
	const { data } = registration;
	data({ data: new Blob([connack.subarray(0, 2)]) });
	data({ data: Uint8Array.of(0, 0).buffer });
	await setImmediate();
	bridge.receive(subscribe);
	data({ data: suback(writes.at(-1).bytes, config.downTopic) });
	const payload = Buffer.concat([Buffer.from([0, 0]), message(config.downTopic, '0')]);
	data({ data: payload.subarray(2) });
	await setImmediate();
	assert.equal(serial.at(-1), '+MQTTSUBRECV:0,"lab/01/led",1,0\r\n');
	bridge.stop();
	assert.equal(closed, registration.id);
	const count = serial.length;
	data({ data: payload.subarray(2) });
	await setImmediate();
	assert.equal(serial.length, count);
});

test('未提供 WS/WSS 传输时明确拒绝联网', (t) => {
	const { bridge, events, serial } = setup(t, generic);
	bridge.start({ authorizedUrl: generic.url, secret });
	assert.match(events.at(-1).text, /未接入 MQTT/u);
	assert.equal(events.at(-1).connected, false);
	bridge.receive('AT+MQTTCONN=0');
	assert.equal(serial.at(-1), 'ERROR\r\n');
});

test('服务器保留内容跨串口重连存在，可通过空载荷移除', (t) => {
	const { bridge, serial, events, start } = lab(t);
	bridge.receive('AT+MQTTPUB=0,"lab/01/led","1",1,1');
	bridge.receive('AT+MQTTCLEAN=0');
	bridge.receive('AT+MQTTCONN=0');
	bridge.receive(subscribe);
	assert.equal(serial.at(-1), '+MQTTSUBRECV:0,"lab/01/led",1,1\r\n');
	assert.match(events.at(-1).text, /保留/u);
	bridge.receive('AT+MQTTPUB=0,"lab/01/led","",1,1');
	bridge.receive(subscribe);
	assert.equal(serial.at(-1), 'OK\r\n');
	bridge.receive('AT+MQTTPUB=0,"lab/01/led","1",1,1');
	bridge.stop();
	start();
	bridge.receive(subscribe);
	assert.equal(serial.at(-1), '+MQTTSUBRECV:0,"lab/01/led",1,1\r\n');
});

test('丢弃二进制下行，凭据反射不进日志，断开时中止未完成的 AT 操作', (t) => {
	const { start, events, serial, bridge, config, writes } = peer(t);
	const socket = start();
	socket.data(connack);
	bridge.receive(subscribe);
	socket.data(suback(writes.at(-1), config.downTopic));
	socket.data(message(config.downTopic, Buffer.from([255])));
	assert.match(events.at(-1).text, /UTF-8/u);
	assert.equal(events.at(-1).connected, true);
	socket.data(message(config.downTopic, secret));
	assert.equal(JSON.stringify(events).includes(secret), false);
	bridge.receive('AT+MQTTPUB=0,"t","hello",1,0');
	socket.close();
	assert.deepEqual(serial.slice(-2), ['ERROR\r\n', '+MQTTDISCONNECTED:0\r\n']);
});

test('无浏览器 URL 构造器的扩展上下文可连接授权的 WSS 地址，拒绝歧义主机和端口', (t) => {
	const saved = globalThis.URL;
	try {
		globalThis.URL = undefined;
		const { start, config, serial, bridge } = peer(t);
		const socket = start();
		socket.data(connack);
		bridge.receive('AT+MQTTCONN?');
		assert.equal(serial.at(-2), '+MQTTCONN:0,5,8,"broker.invalid",8084,"/mqtt",0\r\n');
		validateMqttConfig({ ...config, url: 'wss://192.0.2.17:443/mqtt' });
		for (const url of ['wss://host:99999/mqtt', 'wss://host:/mqtt', 'wss://127.1/', 'wss://0177.0.0.1/', 'wss://foo..example.invalid/', 'wss://host:443/a/../b'])
			assert.throws(() => validateMqttConfig({ ...config, url }));
	}
	finally {
		globalThis.URL = saved;
	}
});

test('通用 MQTT 允许完整的 512 字节 Client ID，按 UTF-8 字节数拒绝越界', () => {
	const config = { ...defaultMqttConfig(), ...generic };
	const suffix = '|securemode=2,signmethod=hmacsha256,timestamp=1234567890123|';
	const id = `设备${'X'.repeat(512 - Buffer.byteLength(`设备${suffix}`))}${suffix}`;
	assert.equal(Buffer.byteLength(id), 512);
	validateMqttConfig({ ...config, clientId: id });
	assert.throws(() => validateMqttConfig({ ...config, clientId: `${id}x` }), /512/u);
	assert.throws(() => validateMqttConfig({ ...config, clientId: '温'.repeat(171) }), /512/u);
});

for (const mode of ['transparent', 'at']) {
	test(`通用 MQTT ${mode} 原样携带合成设备的长标识、用户名、密码、系统主题及 JSON`, (t) => {
		const clientId = `dev001.${'x'.repeat(100)}|securemode=2,signmethod=hmacsha256,timestamp=1234567890123|`;
		const username = 'dev001&demoPK';
		const password = '0123456789abcdef'.repeat(4);
		const upTopic = '/sys/demoPK/dev001/thing/event/property/post';
		const downTopic = '/sys/demoPK/dev001/thing/service/property/set';
		const { start, writes, bridge, events, serial } = peer(t, { ...generic, mode, clientId, username, upTopic, downTopic });
		const socket = start(password);
		assert.deepEqual(readLogin(writes.shift()), [clientId, username, password]);
		socket.data(connack);
		if (mode === 'at') {
			assert.equal(writes.length, 0);
			bridge.receive(`AT+MQTTSUB=0,"${downTopic}",0`);
		}
		socket.data(suback(writes.shift(), downTopic));
		const up = '{ "id":"502", "params":{"温度":23.50}, "method":"thing.event.property.post" }';
		const down = '{ "id":"01", "params":{"led":1}, "method":"thing.service.property.set" }';
		bridge.receive(mode === 'at' ? `AT+MQTTPUB=0,"${upTopic}",${JSON.stringify(up)},0,0` : up);
		const frame = readPacket(writes.shift(), 0x30);
		assert.equal(frame.text(), upTopic);
		assert.deepEqual(frame.rest(), Buffer.from(up));
		socket.data(message(downTopic, down));
		const prefix = mode === 'at' ? `+MQTTSUBRECV:0,"${downTopic}",${Buffer.byteLength(down)},` : '';
		assert.equal(serial.at(-1), `${prefix + down}\r\n`);
		assert.equal(writes.length, 0);
		assert.equal(JSON.stringify(events).includes(password), false);
	});
}

function sdkSocket(t) {
	const old = globalThis.eda;
	t.after(() => {
		globalThis.eda = old;
	});
	const writes = [];
	const registrations = [];
	const closed = [];
	globalThis.eda = {
		sys_WebSocket: {
			register: (id, url, data, open, protocol) => registrations.push({ id, url, data, open, protocol }),
			send: (id, bytes) => writes.push({ id, data: typeof bytes === 'string' ? bytes : Buffer.from(bytes) }),
			close: id => closed.push(id),
		},
	};
	return { writes, registrations, closed };
}

const code = 'abc0123456789def'.repeat(2);

test('MQTT 与 MQTTS 原生监听地址不接受路径、认证或查询，明文只放行本地和私网', () => {
	for (const url of [
		'mqtt://broker.invalid',
		'mqtt://172.32.0.1',
		'mqtt://10.1.2.3/',
		'mqtt://localhost?a=1',
		'mqtts://a:b@broker.invalid',
		'mqtts://broker.invalid#test',
		'mqtts://broker.invalid/mqtt',
		'mqtts://broker.invalid:0',
		'mqtts://broker.invalid:65536',
		'mqtts://broker.invalid\nanother',
		'mqtts://broKer.invalid',
		'mqttſ://broker.invalid',
		`wss://broker.invalid/${'a'.repeat(512)}`,
	]) {
		assert.equal(mqttEndpoint(url), undefined);
		assert.throws(() => validateMqttConfig({ ...defaultMqttConfig(), url }));
	}
	for (const url of ['mqtt://localhost', 'mqtt://127.0.0.1', 'mqtt://10.3.4.5', 'mqtt://172.16.0.1', 'mqtt://192.168.1.12'])
		assert.deepEqual(mqttEndpoint(url), { hostname: url.slice(7), port: '1883', path: '', secure: false, tcp: true, scheme: 1 });
	assert.deepEqual(mqttEndpoint('mqtts://Broker.invalid'), { hostname: 'broker.invalid', port: '8883', path: '', secure: true, tcp: true, scheme: 3 });
});

for (const [url, endpoint] of [
	['mqtt://192.168.1.55', '1,"192.168.1.55",1883,"",0'],
	['mqtts://Broker.invalid:9443', '3,"broker.invalid",9443,"",0'],
]) {
	test(`本机桥只向固定回环地址发送配对帧，精确 OK 后才放行登录与二进制 MQTT ${url}`, async (t) => {
		const { writes, registrations, closed } = sdkSocket(t);
		const { bridge, events, serial, config } = setup(t, { ...generic, url }, edaTcpMqttTransport(code));
		bridge.start({ authorizedUrl: generic.url, secret });
		assert.equal(registrations.length, 0);
		bridge.start({ authorizedUrl: url, secret });
		assert.equal(registrations.length, 1);
		const { open, data, id, protocol, url: service } = registrations[0];
		assert.equal(service, 'ws://127.0.0.1:58084/mqtt');
		assert.equal(protocol, 'cosim-mqtt-v1');
		assert.equal(writes.length, 0);
		open();
		open();
		assert.deepEqual(writes, [{ id, data: `COSIM ${code} ${url}` }]);
		bridge.receive(subscribe);
		assert.equal(serial.at(-1), 'ERROR\r\n');
		assert.equal(writes.length, 1);
		data({ data: 'OK' });
		assert.deepEqual(readLogin(writes.at(-1).data), [config.clientId, config.username, secret]);
		assert.equal(events.at(-1).connected, false);
		data({ data: new Blob([connack.subarray(0, 1)]) });
		data({ data: connack.subarray(1) });
		await setImmediate();
		assert.equal(serial.at(-1), `+MQTTCONNECTED:0,${endpoint}\r\n`);
		bridge.receive('AT+MQTTCONN?');
		assert.equal(serial.at(-2), `+MQTTCONN:0,5,${endpoint}\r\n`);
		bridge.receive(subscribe);
		data({ data: suback(writes.at(-1).data, config.downTopic) });
		data({ data: message(config.downTopic, '1') });
		await setImmediate();
		assert.equal(serial.at(-1), '+MQTTSUBRECV:0,"lab/01/led",1,1\r\n');
		bridge.stop();
		assert.deepEqual([...writes.at(-1).data], [0xE0, 0]);
		assert.deepEqual(closed, [id]);
		for (const credential of [code, secret])
			assert.equal(JSON.stringify({ events, serial }).includes(credential), false);
	});
}

test('地址类型和传输必须匹配，普通 WebSocket 不会代发本机桥连接码或 MQTT 凭据', (t) => {
	const { writes, registrations } = sdkSocket(t);
	const url = 'mqtt://10.22.33.44';
	for (const [destination, transport] of [
		[url, edaMqttTransport],
		[generic.url, edaTcpMqttTransport(code)],
		[url, edaTcpMqttTransport(code.toUpperCase())],
		[url, edaTcpMqttTransport('')],
		[url, edaTcpMqttTransport(`${code} more`)],
	]) {
		const { bridge, events } = setup(t, { ...generic, url: destination }, transport);
		bridge.start({ authorizedUrl: destination, secret });
		assert.equal(events.at(-1).connected, false);
		assert.equal(events.at(-1).type, 'error');
	}
	assert.deepEqual(registrations, []);
	assert.deepEqual(writes, []);
});

test('配对失败、提前二进制、过期 OK 和连接关闭均不会放行 MQTT 密码', (t) => {
	const { writes, registrations, closed } = sdkSocket(t);
	const url = 'mqtts://secure.invalid';
	for (const frame of ['ERROR', 'OK\n', new Uint8Array([79, 75]), connack, null]) {
		const { bridge, events, serial } = setup(t, { ...generic, url }, edaTcpMqttTransport(code));
		bridge.start({ authorizedUrl: url, secret });
		const { open, data, id } = registrations.at(-1);
		open();
		if (frame === null)
			bridge.stop();
		else
			data({ data: frame });
		data({ data: 'OK' });
		open();
		assert.equal(closed.at(-1), id);
		assert.equal(events.at(-1).connected, false);
		assert.equal(serial.length, 0);
	}
	assert.equal(writes.length, registrations.length);
	assert.ok(writes.every(write => write.data === `COSIM ${code} ${url}`));
});
