import { mqttEndpoint } from './config.ts';

interface Socket {
	send: (data: Uint8Array<ArrayBuffer>) => void;
	close: () => void;
}

interface Handlers {
	open: () => void;
	data: (data: Uint8Array) => void;
	close: () => void;
}

export type MqttTransport = (url: string, handlers: Handlers) => Socket;

let socketNumber = 0;
const limit = 65536;
const tcpBridge = 'ws://127.0.0.1:58084/mqtt';

// The SDK receives MessageEvent objects but has no close notification. Keep
// Blob conversions in wire order and let the session detect silent loss by ping.
function socket(url: string, handlers: Handlers, hello?: string): Socket {
	const id = `cosim-mqtt-${Date.now()}-${++socketNumber}`;
	let state: 'connecting' | 'pairing' | 'ready' | 'closed' = 'connecting';
	let queued = 0;
	let frames = 0;
	let chain = Promise.resolve();

	const close = () => {
		if (state !== 'closed') {
			state = 'closed';
			hello = undefined;
			try {
				eda.sys_WebSocket.close(id, 1000);
			}
			catch { /* A destroyed editor context may already have closed it. */ }
		}
	};
	const fail = () => {
		if (state !== 'closed') {
			close();
			handlers.close();
		}
	};
	const ready = () => {
		state = 'ready';
		handlers.open();
	};
	const connected = () => {
		if (state !== 'connecting')
			return;
		if (!hello)
			return ready();
		state = 'pairing';
		try {
			eda.sys_WebSocket.send(id, hello);
		}
		catch {
			fail();
		}
		hello = undefined;
	};

	eda.sys_WebSocket.register(id, url, ({ data }) => {
		if (state === 'closed')
			return;
		// Never release MQTT CONNECT (which can contain a password) until
		// the local bridge accepts this exact endpoint and pairing code.
		if (state === 'pairing' && data === 'OK')
			return ready();
		const size = data?.byteLength ?? data?.size;
		if (state !== 'ready' || !Number.isInteger(size) || size < 1 || size + queued > limit || frames >= 128)
			return fail();
		frames++;
		queued += size;
		chain = chain.then(async () => {
			if (state !== 'ready')
				return;
			let bytes: Uint8Array;
			if (ArrayBuffer.isView(data))
				bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
			else if (Object.prototype.toString.call(data) === '[object ArrayBuffer]')
				bytes = new Uint8Array(data);
			else
				bytes = new Uint8Array(await data.arrayBuffer());
			frames--;
			queued -= size;
			if (state === 'ready')
				handlers.data(bytes);
		}).catch(fail);
	}, connected, hello ? 'cosim-mqtt-v1' : 'mqtt');
	return {
		send: (bytes) => {
			if (state !== 'ready' || !ArrayBuffer.isView(bytes))
				throw new Error('MQTT 传输通道尚未就绪或数据格式错误');
			eda.sys_WebSocket.send(id, bytes);
		},
		close,
	};
}

export const edaMqttTransport: MqttTransport = (url, handlers) => {
	const endpoint = mqttEndpoint(url);
	if (!endpoint || endpoint.tcp)
		throw new Error('WebSocket 直连仅支持 WS/WSS 地址');
	return socket(url, handlers);
};

export function edaTcpMqttTransport(code: string): MqttTransport {
	return (url, handlers) => {
		if (!mqttEndpoint(url)?.tcp)
			throw new Error('本机桥仅支持 MQTT/MQTTS 地址');
		if (typeof code !== 'string' || !/^[a-f0-9]{32}$/u.test(code))
			throw new Error('本机桥连接码需为 32 位小写十六进制字符');
		return socket(tcpBridge, handlers, `COSIM ${code} ${url}`);
	};
}
