import type { Part } from '../board.ts';
import type { MqttAccess, MqttEvent } from '../mqtt/bridge.ts';
import type { MqttConfig } from '../mqtt/config.ts';
import type { MqttTransport } from '../mqtt/transport.ts';
import { MqttBridge } from '../mqtt/bridge.ts';
import { defaultMqttConfig } from '../mqtt/config.ts';
import { SerialDevice } from './serial-device.ts';

export interface MqttBinding {
	config: MqttConfig;
	baud: number;
	access?: MqttAccess;
	bridgeCode?: string;
}

export const defaultBinding = (): MqttBinding => ({ config: defaultMqttConfig(), baud: 115200 });
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export class MqttDevice extends SerialDevice {
	private bridge: MqttBridge;
	private buffer: number[] = [];
	private damaged = false;
	private events: (MqttEvent & { ms: number })[] = [];
	private connected = false;

	constructor(part: Part, mhz: number, binding = defaultBinding(), transport?: MqttTransport) {
		super(part, mhz, binding.baud);
		this.bridge = new MqttBridge(binding.config, {
			serial: line => this.enqueue(encoder.encode(line)),
			event: event => this.record(event),
		}, transport);
		this.bridge.start(binding.access);
	}

	private record(event: MqttEvent) {
		if (this.connected && !event.connected)
			this.cancelQueued();
		this.connected = event.connected;
		this.events.push({ ...event, ms: this.now / this.mhz / 1000 });
		if (this.events.length > 48)
			this.events.shift();
	}

	protected dropped(text: string) {
		this.record({ type: 'error', text, connected: this.connected });
	}

	protected damagedFrame() { this.damaged = true; }

	protected accept(byte: number) {
		if (byte !== 10) {
			if (this.buffer.length >= 1025)
				this.damaged = true;
			else this.buffer.push(byte);
			return;
		}
		if (this.buffer.at(-1) === 13)
			this.buffer.pop();
		try {
			if (this.damaged || this.buffer.length > 1024)
				this.drop('串口行过长或帧损坏，已丢弃');
			else if (this.buffer.length)
				this.bridge.receive(decoder.decode(Uint8Array.from(this.buffer)));
		}
		catch {
			this.drop('串口文本解码失败，请检查波特率和接线');
		}
		this.damaged = false;
		this.buffer.length = 0;
	}

	report() {
		return {
			connected: this.connected,
			...this.counters(),
			events: this.events.slice(),
		};
	}

	stop() {
		this.bridge.stop();
		super.stop();
	}
}
