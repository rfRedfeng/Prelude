// Only these non-secret fields belong to a diagram. The controller supplies
// the exact approved broker URL and the credential separately for each run.
export interface MqttConfig {
	provider: 'generic';
	mode: 'at' | 'mapping' | 'transparent';
	url: string;
	clientId: string;
	username: string;
	upTopic: string;
	downTopic: string;
	upKey: string;
	downKey: string;
	upField: string;
	downField: string;
	qos: 0 | 1;
	retain: boolean;
}

export function defaultMqttConfig(): MqttConfig {
	return {
		provider: 'generic',
		mode: 'at',
		url: '',
		clientId: 'cosim-01',
		username: '',
		upTopic: '',
		downTopic: '',
		upKey: '',
		downKey: '',
		upField: '',
		downField: '',
		qos: 0,
		retain: false,
	};
}

export function isTopic(value: string) {
	return value.trim() === value && !/\p{Cc}/u.test(value) && value !== '' && !/[#+",\\]/u.test(value)
		&& new TextEncoder().encode(value).length <= 128;
}

// Some EDA script contexts have no browser URL constructor. Permit only
// unambiguous DNS names / dotted IPv4, explicit ports and simple paths there.
// Keep the authorized string unchanged when handing it to sys_WebSocket.
export function mqttEndpoint(value: string) {
	// Match the bridge's ASCII-only endpoint grammar before case folding.
	if (typeof value !== 'string' || value.length > 512 || /\P{ASCII}/u.test(value))
		return;
	const match = /^(wss?|mqtts?):\/\/([\w.-]+|\[[a-f0-9:.]+\])(?::([1-9]\d{0,4}))?(\/[\w./~-]*)?$/iu.exec(value);
	if (!match)
		return;
	const protocol = match[1].toLowerCase();
	const tcp = protocol.startsWith('mqtt');
	if (tcp && match[4])
		return;
	const secure = protocol === 'wss' || protocol === 'mqtts';
	const hostname = match[2].toLowerCase();
	const defaultPort = tcp ? (secure ? '8883' : '1883') : (secure ? '443' : '80');
	const port = match[3] || defaultPort;
	const path = tcp ? '' : match[4] || '/';
	if (Number(port) > 65535 || path.split('/').some(part => part === '.' || part === '..'))
		return;
	if (hostname.startsWith('[')) {
		// IPv6 validation requires the host URL parser.
		try {
			if (!new URL(value).hostname)
				return;
		}
		catch {
			return;
		}
	}
	else {
		const parts = hostname.split('.');
		if (hostname.length > 253 || parts.some(part => !/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/u.test(part)))
			return;
		if (/^(?:\d+|0x[a-f0-9]*)$/u.test(parts.at(-1)!)
			&& (parts.length !== 4 || parts.some(part => !/^(?:0|[1-9]\d{0,2})$/u.test(part) || Number(part) > 255))) {
			return;
		}
	}
	if (!secure && hostname !== 'localhost' && hostname !== '127.0.0.1') {
		// Never use DNS or prefix matching to decide whether a host is private.
		const parts = hostname.split('.');
		if (parts.length !== 4 || parts.some(part => !/^\d+$/u.test(part)))
			return;
		const [a, b] = parts.map(Number);
		if (a !== 10 && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168))
			return;
	}
	// ESP-AT scheme 3 verifies the server certificate without a client certificate.
	const scheme = tcp ? (secure ? 3 : 1) : (secure ? 8 : 6);
	return { hostname, port, path, secure, tcp, scheme };
}

export function validateMqttConfig(config: MqttConfig): void {
	if (!config || config.provider !== 'generic'
		|| !['at', 'mapping', 'transparent'].includes(config.mode) || ![0, 1].includes(config.qos)
		|| typeof config.retain !== 'boolean') {
		throw new Error('请核对 MQTT 配置、串口模式、QoS 0 或 1 和保留消息开关');
	}
	const strings = [config.clientId, config.username, config.url, config.upTopic, config.downTopic, config.upKey, config.downKey, config.upField, config.downField];
	if (strings.some(value => typeof value !== 'string' || value.length > 512 || /\p{Cc}/u.test(value)))
		throw new Error('MQTT 配置项缺失、过长或含控制字符');
	if (!config.clientId.trim() || new TextEncoder().encode(config.clientId).length > 512)
		throw new Error('Client ID 需填写 1 到 512 个 UTF-8 字节');
	// Firmware supplies the actual topics in AT mode. The other two modes
	// subscribe on connection, so the user must explicitly select both.
	const firmwareTopics = config.mode === 'at' && !config.upTopic && !config.downTopic;
	if (!firmwareTopics && (!isTopic(config.upTopic) || !isTopic(config.downTopic) || config.upTopic === config.downTopic
		|| config.upTopic === `${config.downTopic}/state`)) {
		throw new Error('上下行及状态主题须不同，最多 128 字节，不支持通配符、双引号、逗号和反斜线');
	}
	if (config.mode === 'mapping' && (config.upKey === config.downKey
		|| [config.upKey, config.downKey].some(key => !/^[a-z_]\w{0,31}$/iu.test(key)))) {
		throw new Error('串口键名须不同，只能用字母、数字和下划线，不能以数字开头，最多 32 字符');
	}
	if (config.mode === 'mapping') {
		if (config.upField === config.downField || [config.upField, config.downField].some(key => !/^[a-z_][\w:-]{0,63}$/iu.test(key)))
			throw new Error('上下行属性须不同，最多 64 字符，使用字母或下划线开头');
	}
	if (config.url && !mqttEndpoint(config.url)) {
		throw new Error('请填写 MQTT/MQTTS 或 WS/WSS 地址，不含凭据或查询参数。MQTT/MQTTS 不带路径。明文连接仅限私有 IPv4、127.0.0.1 和 localhost');
	}
}
