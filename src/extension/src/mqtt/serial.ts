import type { MqttConfig } from './config.ts';
import { isTopic } from './config.ts';

type Qos = MqttConfig['qos'];
type Command = {
	kind: 'sub';
	topic: string;
	qos: Qos;
} | {
	kind: 'pub';
	topic: string;
	qos: Qos;
	retain: boolean;
	payload: string;
};

export function lineBytes(value: string) {
	return new TextEncoder().encode(value).length;
}

function switchValue(value: unknown) {
	if (value === 0 || value === '0')
		return '0';
	if (value === 1 || value === '1')
		return '1';
	throw new Error('开关值须为 0 或 1');
}

function decimalValue(value: string) {
	if (!/^[+-]?\d+(?:\.\d+)?$/u.test(value) || !Number.isFinite(Number(value)))
		throw new Error('上行属性须为十进制数值');
	return Number(value);
}

function at(line: string): Command {
	const sub = /^AT\+MQTTSUB=0,"([^"]+)",([01])$/u.exec(line);
	if (sub && isTopic(sub[1]))
		return { kind: 'sub', topic: sub[1], qos: Number(sub[2]) as Qos };
	const pub = /^AT\+MQTTPUB=0,"([^"]+)","((?:[^"\\]|\\[",\\])*)",([01]),([01])$/u.exec(line);
	if (pub && isTopic(pub[1])) {
		return {
			kind: 'pub',
			topic: pub[1],
			qos: Number(pub[3]) as Qos,
			retain: pub[4] === '1',
			payload: pub[2].replace(/\\([",\\])/gu, '$1'),
		};
	}
	// Never echo a rejected line: it might be an AT+MQTTUSERCFG password.
	throw new Error('AT 指令、主题或参数无效，仅支持预设连接、精确主题和 QoS 0/1');
}

export function serialCommand(config: MqttConfig, line: string): Command {
	if (config.mode === 'transparent') {
		if (!line || lineBytes(line) > 1024 || /[\r\n\0]/u.test(line))
			throw new Error('透传只接受 1 到 1024 字节的单行文本');
		return { kind: 'pub', topic: config.upTopic, payload: line, qos: config.qos, retain: config.retain };
	}
	if (lineBytes(line) > 1024 || /\p{Cc}/u.test(line))
		throw new Error('串口行超过 1024 字节或含控制字符');
	if (config.mode === 'at')
		return at(line);
	const { upKey, downKey, upTopic, downTopic, qos, retain } = config;
	const split = line.indexOf('=');
	const key = line.slice(0, split);
	const payload = line.slice(split + 1);
	if (split < 1 || (key !== upKey && key !== downKey))
		throw new Error('串口键名与映射不匹配');
	const state = key === downKey;
	const topic = state ? `${downTopic}/state` : upTopic;
	const value = state ? Number(switchValue(payload)) : decimalValue(payload);
	const field = state ? config.downField : config.upField;
	return {
		kind: 'pub',
		topic,
		qos,
		retain,
		payload: JSON.stringify({ [field]: value }),
	};
}

export function serialNotification(config: MqttConfig, topic: string, payload: string) {
	if (config.mode !== 'mapping') {
		const size = lineBytes(payload);
		if (size > 1024 || (!size && config.mode === 'transparent') || /[\r\n\0]/u.test(payload))
			throw new Error('下行仅支持不超过 1024 字节的单行文本');
		if (config.mode === 'transparent')
			return payload;
		return `+MQTTSUBRECV:0,"${topic}",${size},${payload}`;
	}
	const value = JSON.parse(payload)?.[config.downField];
	return `${config.downKey}=${switchValue(value)}`;
}
