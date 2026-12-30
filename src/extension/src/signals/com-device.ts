import type { Part } from '../board.ts';
import { SerialDevice } from './serial-device.ts';

let sequence = 0;

// Byte-transparent, including 00 and FF. Never reuse a port selection or a
// pending host write after a new engine is started, even on the same sheet.
export class ComDevice extends SerialDevice {
	readonly session = `${Date.now()}-${++sequence}`;
	private ring = new Uint8Array(8192);

	constructor(part: Part, mhz: number, baud = 115200) {
		super(part, mhz, baud);
	}

	get received() { return this.rxBytes; }

	protected accept(byte: number) {
		this.ring[(this.rxBytes - 1) % this.ring.length] = byte;
	}

	send(bytes: number[]) {
		if (!Array.isArray(bytes) || !bytes.length || bytes.length > 1024 || bytes.some(b => !Number.isInteger(b) || b < 0 || b > 255))
			throw new Error('串口一次可发送 1 至 1024 个字节');
		if (!this.enqueue(Uint8Array.from(bytes)))
			throw new Error('发送队列已满，请降低发送频率');
	}

	report(after = 0) {
		const start = Math.max(0, this.rxBytes - this.ring.length, Math.min(this.rxBytes, Number.isSafeInteger(after) ? after : 0));
		const end = Math.min(start + 2048, this.rxBytes);
		const bytes = [];
		for (let i = start; i < end; i++)
			bytes.push(this.ring[i % this.ring.length]);
		return { ...this.counters(), session: this.session, start, bytes };
	}
}
