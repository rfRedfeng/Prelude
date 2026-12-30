import type { Bytes } from './packet.ts';
import type { MqttTransport } from './transport.ts';
import { field, join, packet, u16 } from './packet.ts';

interface Login {
	clientId: string;
	username: string;
	password: string;
}

function connectPacket(login: Login) {
	const { clientId, username, password } = login;
	// MQTT 3.1.1, clean session, no Will, 60 s keep-alive.
	const flags = 2 | (username ? 128 : 0) | (password ? 64 : 0);
	const parts = [field('MQTT'), Uint8Array.of(4, flags, 0, 60), field(clientId)];
	if (username)
		parts.push(field(username));
	if (password)
		parts.push(field(password));
	return packet(0x10, ...parts);
}

interface SessionEvents {
	ready: () => void;
	message: (topic: string, payload: string | undefined, retained: boolean) => void;
	disconnected: (reason: string) => void;
}

interface Pending {
	kind: 'sub' | 'pub';
	deadline: number;
	done: (ok: boolean) => void;
	qos: number;
}

// One object per physical connection. No replay of commands across power
// cycles. Only SUBSCRIBE (one filter per packet) and PUBLISH QoS 0/1.
export class MqttSession {
	private readonly events: SessionEvents;
	private socket?: ReturnType<MqttTransport>;
	private state: 'opening' | 'auth' | 'ready' | 'closed' = 'opening';
	#connect?: Bytes;
	private input: Bytes = new Uint8Array();
	private nextId = 1;
	private pending = new Map<number, Pending>();
	private timer?: ReturnType<typeof setTimeout>;
	private deadline = Date.now() + 15000;
	private awaitingPing = false;

	constructor(events: SessionEvents) {
		this.events = events;
	}

	start(url: string, transport: MqttTransport, login: Login) {
		// A test or host can notify open synchronously inside register().
		this.#connect = connectPacket(login);
		let opened = false;
		const open = () => {
			opened = true;
			if (this.socket && this.#connect && this.state === 'opening') {
				this.state = 'auth';
				const packet = this.#connect;
				this.#connect = undefined;
				this.write(packet);
			}
		};
		try {
			const socket = transport(url, {
				open,
				data: bytes => this.consume(bytes),
				close: () => this.fail('传输通道断开、配对失败或收到非二进制消息'),
			});
			if (this.state === 'closed') {
				socket.close();
				return;
			}
			this.socket = socket;
			this.watch();
			if (opened)
				open();
		}
		catch {
			this.fail('无法建立 MQTT 通道，请检查地址、连接码和扩展外部交互权限');
		}
	}

	private watch() {
		if (this.state === 'closed')
			return;
		const now = Date.now();
		for (const item of this.pending.values()) {
			if (now >= item.deadline)
				return this.fail('等待 MQTT 确认超时');
		}
		if (now >= this.deadline) {
			if (this.state !== 'ready')
				return this.fail('等待传输通道或 MQTT 登录超时');
			if (this.awaitingPing)
				return this.fail('MQTT 心跳超时');
			this.deadline = now + 15000;
			this.awaitingPing = true;
			if (!this.write(Uint8Array.of(0xC0, 0)))
				return;
		}
		this.timer = setTimeout(() => this.watch(), 1000);
	}

	private fail(reason: string) {
		if (this.state !== 'closed') {
			this.stop();
			this.events.disconnected(reason);
		}
	}

	stop() {
		const notify = this.state === 'ready';
		this.state = 'closed';
		this.#connect = undefined;
		clearTimeout(this.timer);
		this.pending.clear();
		this.input = new Uint8Array();
		const socket = this.socket;
		this.socket = undefined;
		try {
			if (notify)
				socket?.send(Uint8Array.of(0xE0, 0));
		}
		catch { /* The connection may already be broken. */ }
		try {
			socket?.close();
		}
		catch { /* The host may no longer own this socket. */ }
	}

	private write(data: Bytes) {
		try {
			this.socket!.send(data);
			return this.state !== 'closed';
		}
		catch {
			this.fail('MQTT 发送失败，请重新启动连接');
			return false;
		}
	}

	private request(kind: Pending['kind'], qos: number, done: Pending['done']) {
		if (this.pending.size >= 16) {
			done(false);
			return 0;
		}
		while (this.pending.has(this.nextId))
			this.nextId = this.nextId % 65535 + 1;
		const id = this.nextId;
		this.nextId = id % 65535 + 1;
		this.pending.set(id, { kind, qos, done, deadline: Date.now() + 15000 });
		return id;
	}

	subscribe(topic: string, qos: 0 | 1, done: Pending['done']) {
		const id = this.request('sub', qos, done);
		if (id)
			this.write(packet(0x82, u16(id), field(topic), Uint8Array.of(qos)));
	}

	publish(topic: string, payload: string, qos: 0 | 1, retain: boolean, done: Pending['done']) {
		const id = qos ? this.request('pub', qos, done) : 0;
		if (qos && !id)
			return;
		const header = 0x30 | (qos << 1) | Number(retain);
		const bytes = packet(header, field(topic), id ? u16(id) : new Uint8Array(), new TextEncoder().encode(payload));
		if (this.write(bytes) && !qos)
			done(true);
	}

	// WebSocket messages may carry part of a packet or several packets.
	private consume(bytes: Uint8Array) {
		if (this.state === 'closed')
			return;
		if (bytes.length > 65536)
			return this.fail('传输报文过长');
		this.input = join(this.input, bytes);
		try {
			while (this.input.length >= 2) {
				let pos = 1;
				let remaining = 0;
				let digit;
				do {
					if (pos > 4)
						return this.fail('MQTT 长度编码错误');
					if (pos >= this.input.length)
						return;
					digit = this.input[pos++];
					remaining += (digit & 127) * 128 ** (pos - 2);
					if (remaining > 8192)
						return this.fail('MQTT 报文超过 8192 字节');
				} while (digit & 128);
				if (this.input.length < pos + remaining)
					return;
				const header = this.input[0];
				const body = this.input.subarray(pos, pos + remaining);
				this.input = this.input.subarray(pos + remaining);
				this.process(header, body);
			}
		}
		catch {
			this.fail('MQTT 报文无法解析');
		}
	}

	private process(header: number, body: Bytes) {
		if (this.state === 'auth' && header === 0x20 && body.length === 2 && body[0] === 0) {
			if (body[1]) {
				const reason = ['', '协议版本', 'Client ID', '服务不可用', '用户名或密码', '未获授权'][body[1]];
				return this.fail(`MQTT 拒绝连接（${reason || '未知原因'}，代码 ${body[1]}）`);
			}
			this.state = 'ready';
			this.deadline = Date.now() + 45000;
			this.events.ready();
			return;
		}
		if (this.state !== 'ready')
			return this.fail('MQTT 登录应答无效');
		if (header === 0xD0 && !body.length && this.awaitingPing) {
			this.awaitingPing = false;
			this.deadline = Date.now() + 45000;
			return;
		}
		const first = (body[0] << 8) | body[1];
		if ((header === 0x90 && body.length === 3) || (header === 0x40 && body.length === 2)) {
			const ack = this.pending.get(first);
			if (!ack || ack.kind !== (header === 0x90 ? 'sub' : 'pub')
				|| (header === 0x90 && body[2] !== 128 && body[2] > ack.qos)) {
				return this.fail('MQTT 确认编号或 QoS 不匹配');
			}
			this.pending.delete(first);
			ack.done(body[2] !== 128);
			return;
		}
		if ((header >> 4) !== 3)
			return this.fail('收到不支持的 MQTT 报文');
		const qos = (header >> 1) & 3;
		const pos = 2 + first;
		if (qos > 1 || (!qos && (header & 8)) || !first || pos + 2 * qos > body.length)
			return this.fail('MQTT 下行头无效');
		const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
		const topic = decoder.decode(body.subarray(2, pos));
		if (/[#+\p{Cc}]/u.test(topic))
			return this.fail('MQTT 主题无效');
		if (qos) {
			if (!(body[pos] || body[pos + 1]))
				return this.fail('MQTT 下行编号无效');
			if (!this.write(Uint8Array.of(0x40, 2, body[pos], body[pos + 1])))
				return;
		}
		// MQTT allows binary payloads. Reject an individual non-text value
		// without taking down a valid session or executing replacement text.
		let payload: string | undefined;
		try {
			payload = decoder.decode(body.subarray(pos + qos * 2));
		}
		catch { /* The serial bridge will report this discarded value. */ }
		this.events.message(topic, payload, Boolean(header & 1));
	}
}
