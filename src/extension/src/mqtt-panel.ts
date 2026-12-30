import type { Board } from './board.ts';
import type { MqttConfig } from './mqtt/index.ts';
import type { Simulation } from './session.ts';
import type { MqttBinding, MqttDevice } from './signals/mqtt-device.ts';
import { mqttExample } from './firmware-examples.ts';
import { telemetry } from './monitor.ts';
import { mqttEndpoint, validateMqttConfig } from './mqtt/index.ts';
import { mqttPins, mqttProfile } from './registry.ts';
import { defaultBinding } from './signals/mqtt-device.ts';
import { baudRates } from './signals/serial-device.ts';

interface Request {
	action: 'poll' | 'save';
	slot: number;
	baud?: number;
	config?: MqttConfig;
	authorizedUrl?: string;
	secret?: string;
	bridgeCode?: string;
}

function identity(c: MqttConfig) {
	return JSON.stringify([c.provider, c.url, c.clientId, c.username]);
}

export function configureMqtt(request: Request, previous?: MqttBinding): MqttBinding {
	const { config, baud, authorizedUrl } = request;
	if (!config || !baud || !baudRates.includes(baud))
		throw new Error('请核对串口波特率和连接配置');
	validateMqttConfig(config);
	// Copy only the specified config fields. No credential from a request is
	// included in a telemetry message, a circuit, an MCP report or a file.
	const binding = defaultBinding();
	binding.baud = baud;
	for (const key of Object.keys(binding.config) as (keyof MqttConfig)[])
		Object.assign(binding.config, { [key]: config[key] });
	if (!config.url)
		return binding;
	if (authorizedUrl !== config.url)
		throw new Error('请先确认本次允许访问的 MQTT 地址');
	if (mqttEndpoint(config.url)?.tcp) {
		if (typeof request.bridgeCode !== 'string' || !/^[0-9a-f]{32}$/u.test(request.bridgeCode))
			throw new Error('请填写本机 TCP 转接工具显示的连接码');
		binding.bridgeCode = request.bridgeCode;
	}
	const keep = previous && identity(config) === identity(previous.config);
	const secret = request.secret ?? (keep ? previous.access?.secret : '') ?? '';
	if (typeof secret !== 'string' || secret.length > 4096)
		throw new Error('请核对连接凭据');
	if (secret && !config.username)
		throw new Error('使用密码时还需填写用户名');
	binding.access = { authorizedUrl, secret };
	return binding;
}

function devices(sim?: Simulation) {
	return sim?.engine && 'peripherals' in sim.engine ? sim.engine.peripherals.connectors : undefined;
}

export class MqttPanel {
	private settings = new Map<string, MqttBinding>();
	private previous = new Map<string, ReturnType<MqttDevice['report']>>();

	prepare(board: Board) {
		const bindings = new Map<string, MqttBinding>();
		for (const p of board.parts) {
			if (p.profile === mqttProfile)
				bindings.set(p.uid, this.settings.get(p.uid) ?? defaultBinding());
		}
		this.settings = bindings;
		this.previous.clear();
		return bindings;
	}

	finish(sim: Simulation) {
		for (const [uid, device] of devices(sim) ?? [])
			this.previous.set(uid, device.report());
		for (const binding of this.settings.values()) {
			delete binding.access;
			delete binding.bridgeCode;
		}
	}

	clear() {
		this.previous.clear();
		this.settings.clear();
	}

	receive(command: Request, slots: string[], board: Board, sim: Simulation | undefined, locked: boolean) {
		const slot = command.slot;
		if (!Number.isInteger(slot))
			return;
		const uid = slots[slot];
		const part = board.parts.find(p => p.uid === uid && p.profile === mqttProfile);
		if (!part)
			return;
		const device = devices(sim)?.get(uid);
		let error: string | undefined;
		let saved = false;
		try {
			if (command.action === 'save') {
				if (locked || sim)
					throw new Error('请先停止仿真再保存配置');
				this.settings.set(uid, configureMqtt(command, this.settings.get(uid)));
				this.previous.delete(uid);
				saved = true;
			}
		}
		catch (e) {
			error = e instanceof Error ? e.message : '无法操作连接器';
		}
		const { config, baud, access, bridgeCode } = this.settings.get(uid) ?? defaultBinding();
		const report = device?.report() ?? this.previous.get(uid);
		return eda.sys_MessageBus.publish(`${telemetry}-mqtt-${slot}`, {
			ref: part.ref,
			example: mqttExample,
			pins: mqttPins(part),
			config,
			baud,
			saved,
			error,
			running: !!sim,
			paused: !!sim?.engine?.paused,
			connected: !!device && !!report?.connected,
			authorized: !!access && access.authorizedUrl === config.url,
			hasSecret: !!access?.secret,
			hasBridgeCode: !!bridgeCode,
			events: report?.events ?? [],
			rxBytes: report?.rxBytes ?? 0,
			txBytes: report?.txBytes ?? 0,
			errors: report?.errors ?? 0,
		});
	}
}
