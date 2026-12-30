import type { ComDevice } from './signals/com-device.ts';

let instance = 0;
const endpoint = 'ws://127.0.0.1:49623/serial';

// The desktop utility owns the port. A device grants access only to the
// current run, never to previous received bytes or a subsequent boot.
export class SerialBridge {
	private id = '';
	private status: 'off' | 'connecting' | 'connected' = 'off';
	private error?: string;
	private cursor = 0;
	private until = 0;
	private ping = 0;
	private timer?: ReturnType<typeof setTimeout>;
	private pending = 0;
	private device: ComDevice;
	private lastPanel = 0;

	constructor(device: ComDevice) {
		this.device = device;
	}

	report() {
		this.lastPanel = Date.now();
		return { bridge: this.status, bridgeError: this.error };
	}

	close(error?: string) {
		const id = this.id;
		this.id = '';
		this.error = error;
		this.status = 'off';
		if (this.timer !== undefined)
			clearTimeout(this.timer);
		this.timer = undefined;
		if (id) {
			this.device.cancelQueued();
			try {
				eda.sys_WebSocket.close(id, 1000);
			}
			catch { /* The editor may already have released the socket. */ }
		}
	}

	private flush() {
		const now = Date.now();
		if (now > this.until || now - this.lastPanel > 5000)
			return this.close('串口桥或面板超时，已断开');
		if (this.status !== 'connected')
			return;
		try {
			if (now > this.ping) {
				this.ping = now + 2000;
				eda.sys_WebSocket.send(this.id, 'PING');
			}
			const { start, bytes } = this.device.report(this.cursor);
			if (start !== this.cursor)
				return this.close('串口桥读取过慢，接收缓冲已溢出');
			for (let i = 0; i < bytes.length; i += 1024)
				eda.sys_WebSocket.send(this.id, Uint8Array.from(bytes.slice(i, i + 1024)));
			this.cursor += bytes.length;
		}
		catch { this.close('串口桥发送失败'); }
	}

	connect(token: string) {
		if (this.id)
			throw new Error('请先断开本次桥接');
		if (typeof token !== 'string' || !/^[0-9a-f]{32}$/u.test(token))
			throw new Error('请输入本机串口桥显示的连接码');
		const id = `cosim-com-${Date.now()}-${++instance}`;
		this.id = id;
		this.error = undefined;
		this.status = 'connecting';
		this.lastPanel = Date.now();
		this.until = this.lastPanel + 5000;
		this.pending = 0;
		let sequence = Promise.resolve();
		const tick = () => {
			if (this.id !== id)
				return;
			this.flush();
			if (this.id === id)
				this.timer = setTimeout(tick, 25);
		};
		this.timer = setTimeout(tick, 25);
		try {
			eda.sys_WebSocket.register(id, endpoint, ({ data }) => {
				if (this.id !== id)
					return;
				if (this.status === 'connecting') {
					if (data !== 'OK')
						return this.close('串口桥未接受配对');
					this.cursor = this.device.received;
					this.status = 'connected';
					this.ping = 0;
					this.until = Date.now() + 6500;
					return;
				}
				if (data === 'PONG') {
					this.until = Date.now() + 6500;
					return;
				}
				const size = data?.byteLength ?? data?.size;
				if (!Number.isInteger(size) || size < 1 || size > 1024 || this.pending + size > 4096)
					return this.close('串口桥数据格式错误或接收过快');
				this.pending += size;
				sequence = sequence.then(async () => {
					const bytes = ArrayBuffer.isView(data)
						? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
						: new Uint8Array(Object.prototype.toString.call(data) === '[object ArrayBuffer]' ? data : await data.arrayBuffer());
					if (this.id !== id)
						return;
					this.pending -= size;
					this.device.send([...bytes]);
				}).catch(() => {
					if (this.id === id)
						this.close('仿真串口缓冲已满或消息无效');
				});
			}, () => {
				if (this.id !== id)
					return;
				try {
					eda.sys_WebSocket.send(id, `COSIM ${token}`);
				}
				catch { this.close('连接本机串口桥失败'); }
				token = '';
			});
		}
		catch { this.close('请检查外部交互权限及串口桥是否启动'); }
	}
}
