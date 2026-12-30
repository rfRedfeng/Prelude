import type { MqttConfig } from './config.ts';
import type { MqttTransport } from './transport.ts';
import { mqttEndpoint, validateMqttConfig } from './config.ts';
import { lineBytes, serialCommand, serialNotification } from './serial.ts';
import { MqttSession } from './session.ts';

export interface MqttAccess {
	authorizedUrl?: string;
	secret?: string;
}

export interface MqttEvent {
	type: 'status' | 'error' | 'pub' | 'sub' | 'recv';
	text: string;
	connected: boolean;
	topic?: string;
	payload?: string;
}

export interface MqttCallbacks {
	serial: (line: string) => void;
	event: (event: MqttEvent) => void;
}

export class MqttBridge {
	private readonly config: MqttConfig;
	private readonly callbacks: MqttCallbacks;
	private readonly transport?: MqttTransport;
	private session?: MqttSession;
	// Undefined after host stop or denial. An AT disconnect only tears down
	// the socket; reconnect can reuse this run's existing authorization.
	#password?: string;
	private online = false;
	private subscriptions = new Set<string>();
	// MQTT 3.1.1 §3.8.4 permits PUBLISH before SUBACK. Never queue
	// unsolicited input or deliver a command for a rejected subscription.
	private pending = new Map<string, { payload: string; retained: boolean }[]>();
	private waiting = 0;
	private windowStart = 0;
	private sends = 0;

	constructor(config: MqttConfig, callbacks: MqttCallbacks, transport?: MqttTransport) {
		this.config = { ...config };
		this.callbacks = callbacks;
		this.transport = transport;
	}

	private event(type: MqttEvent['type'], text: string, topic?: string, payload?: string) {
		// A remote peer can repeat a credential in an application message.
		// Keep the wire content intact, but never copy it to event history.
		const redact = (value?: string) => this.#password && value?.includes(this.#password) ? '[已隐藏]' : value;
		this.callbacks.event({ type, text, topic: redact(topic), payload: redact(payload), connected: this.online });
	}

	private at(line: string) {
		if (this.config.mode === 'at')
			this.callbacks.serial(`${line}\r\n`);
	}

	private error(text: string) {
		this.event('error', text);
		this.at('ERROR');
	}

	start(access: MqttAccess = {}) {
		this.stop();
		const config = this.config;
		try {
			validateMqttConfig(config);
		}
		catch (error) {
			this.event('error', error instanceof Error ? error.message : 'MQTT 配置无效');
			return;
		}
		if (!config.url)
			return this.event('status', '尚未填写 MQTT 服务器地址，未连接');
		if (access.authorizedUrl !== config.url)
			return this.event('error', '本次运行未授权该 MQTT 服务器地址');
		const password = access.secret ?? '';
		if (typeof password !== 'string' || password.length > 4096)
			return this.event('error', 'MQTT 凭据无效');
		if (password && !config.username)
			return this.event('error', '使用 MQTT 密码时需填写用户名');
		this.#password = password;
		this.open(false);
	}

	private open(requested: boolean) {
		const config = this.config;
		const password = this.#password;
		if (password === undefined)
			return this.error('本次运行未授权连接');
		const session = new MqttSession({
			ready: () => {
				this.ready();
				if (requested && this.online)
					this.at('OK');
			},
			message: (topic, payload, retained) => this.message(topic, payload, retained),
			disconnected: (reason) => {
				const connected = this.online;
				const interrupted = this.waiting > 0;
				this.reset();
				this.event('error', reason);
				if (interrupted)
					this.at('ERROR');
				if (connected)
					this.at('+MQTTDISCONNECTED:0');
				else if (requested)
					this.at('ERROR');
			},
		});
		this.session = session;
		if (!this.transport) {
			this.stop();
			return this.error('当前运行环境未接入 MQTT 传输接口');
		}
		const endpoint = mqttEndpoint(config.url)!;
		const route = endpoint.tcp ? '正在通过本机桥连接 MQTT 服务器' : '正在通过 WebSocket 连接 MQTT 服务器';
		this.event('status', route + (endpoint.secure ? '，等待登录' : '，登录和消息均为明文'));
		session.start(config.url, this.transport, { clientId: config.clientId, username: config.username, password });
	}

	private endpoint() {
		const url = mqttEndpoint(this.config.url)!;
		return [url.scheme, JSON.stringify(url.hostname), url.port, JSON.stringify(url.path), '0'].join(',');
	}

	private ready() {
		const config = this.config;
		this.online = true;
		this.event('status', '已连接 MQTT 服务器');
		this.at(`+MQTTCONNECTED:0,${this.endpoint()}`);
		if (config.mode !== 'at')
			this.subscribe(config.downTopic, config.qos);
	}

	private reset() {
		this.online = false;
		this.session = undefined;
		this.waiting = 0;
		this.subscriptions.clear();
		this.pending.clear();
	}

	stop() {
		this.#password = undefined;
		this.sends = 0;
		this.disconnect();
	}

	private disconnect() {
		const active = this.online || this.session;
		this.session?.stop();
		this.reset();
		if (active)
			this.event('status', '已断开 MQTT 服务器');
	}

	receive(line: string) {
		if (this.config.mode === 'at' && line === 'AT')
			return this.at('OK');
		const now = Date.now();
		if (now - this.windowStart >= 1000) {
			this.windowStart = now;
			this.sends = 0;
		}
		if (++this.sends > 20)
			return this.error('每秒最多处理 20 条联网串口指令');
		if (this.config.mode === 'at' && this.#password !== undefined) {
			if (line === 'AT+MQTTCONN?') {
				const subscribed = this.subscriptions.size > 0;
				const state = this.online ? (subscribed ? 6 : 5) : 3;
				this.at(`+MQTTCONN:0,${state},${this.endpoint()}`);
				return this.at('OK');
			}
			if (line === 'AT+MQTTCLEAN=0') {
				const connected = this.online;
				this.disconnect();
				this.at('OK');
				if (connected)
					this.at('+MQTTDISCONNECTED:0');
				return;
			}
			if (line === 'AT+MQTTCONN=0') {
				if (this.online)
					return this.at('OK');
				if (this.session)
					return this.error('正在连接，请等待登录结果');
				return this.open(true);
			}
		}
		if (!this.online)
			return this.error('未连接 MQTT 服务器，本行未发送');
		try {
			const command = serialCommand(this.config, line);
			if (command.kind === 'sub')
				this.subscribe(command.topic, command.qos);
			else
				this.publish(command.topic, command.payload, command.qos, command.retain);
		}
		catch (error) {
			this.error(error instanceof Error ? error.message : '串口指令无效');
		}
	}

	private subscribe(topic: string, qos: 0 | 1) {
		if (this.pending.has(topic))
			return this.error('正在等待订阅确认');
		if (!this.subscriptions.has(topic) && this.subscriptions.size + this.pending.size >= 10)
			return this.error('最多订阅 10 个主题');
		this.pending.set(topic, []);
		this.waiting++;
		const subscribed = (ok: boolean) => {
			this.waiting--;
			const early = this.pending.get(topic)!;
			this.pending.delete(topic);
			if (!ok)
				return this.error('订阅被拒或待确认消息过多');
			this.subscriptions.add(topic);
			this.event('sub', '订阅成功', topic);
			this.at('OK');
			for (const item of early)
				this.message(topic, item.payload, item.retained);
		};
		this.session!.subscribe(topic, qos, subscribed);
	}

	private publish(topic: string, payload: string, qos: 0 | 1, retain: boolean) {
		this.waiting++;
		const published = (ok: boolean) => {
			this.waiting--;
			if (!ok)
				return this.error('待确认消息过多，本行未发布');
			this.event('pub', qos ? '服务器已确认发布' : '已发送，QoS 0 无确认', topic, payload);
			this.at('OK');
		};
		this.session!.publish(topic, payload, qos, retain, published);
	}

	private message(topic: string, payload: string | undefined, retained: boolean) {
		if (!this.online)
			return;
		if (payload === undefined)
			return this.event('error', '下行不是有效的 UTF-8 文本，已丢弃');
		if (!this.subscriptions.has(topic)) {
			const queued = this.pending.get(topic);
			if (!queued)
				return;
			if (queued.length >= 4 || lineBytes(payload) > 1024)
				return this.event('error', '订阅确认前的下行缓存已满或消息过长', topic);
			queued.push({ payload, retained });
			return;
		}
		try {
			const line = serialNotification(this.config, topic, payload);
			this.event('recv', `收到下行${retained ? '保留消息' : '消息'}`, topic, payload);
			this.callbacks.serial(`${line}\r\n`);
		}
		catch {
			this.event('error', '下行消息不符合串口格式或开关属性要求，已丢弃', topic);
		}
	}
}
