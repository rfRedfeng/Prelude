// A full-duplex 8N1 endpoint. Only pad voltages travel between endpoints.
// Deadlines use the board's absolute cycle clock, not the editor refresh rate.
export class UartWire {
	private hz: number;
	private bit = 0;
	private receive: (byte: number) => void;
	private capacity: number;
	private queue: number[] = [];
	private txAt = Infinity;
	private txStart = 0;
	private txBit = 0;
	private rxAt = Infinity;
	private rxStart = 0;
	private rxBit = 0;
	private previous?: boolean;
	private data = 0;
	high = true;
	errors = 0;

	constructor(mhz: number, baud: number, receive: (byte: number) => void, maxQueue = 4096) {
		this.hz = mhz * 1e6;
		this.receive = receive;
		this.capacity = maxQueue;
		this.setBaud(baud);
	}

	get next() { return Math.min(this.rxAt, this.txAt); }
	get pending() { return this.queue.length; }

	reset() {
		this.queue.length = 0;
		this.high = true;
		this.resetRx();
		this.txAt = Infinity;
		this.errors = 0;
	}

	resetRx() {
		this.previous = undefined;
		this.rxAt = Infinity;
	}

	setBaud(baud: number) {
		const bit = this.hz / baud;
		if (!Number.isFinite(bit) || bit < 4)
			throw new Error('UART 波特率超出仿真时钟范围');
		if (this.bit === bit)
			return;
		this.reset();
		this.bit = bit;
	}

	send(bytes: Uint8Array | number[], now: number) {
		if (this.queue.length + bytes.length > this.capacity)
			return false;
		for (const byte of bytes) this.queue.push(byte & 255);
		if (this.txAt === Infinity && this.queue.length)
			this.begin(now);
		return true;
	}

	private begin(now: number) {
		this.txStart = now;
		this.txBit = 0;
		this.high = false;
		this.txAt = now + Math.round(this.bit);
	}

	update(now: number, rx: boolean | undefined) {
		const before = this.high;
		if (now >= this.txAt) {
			if (++this.txBit === 10) {
				this.queue.shift();
				this.txAt = Infinity;
				if (this.queue.length)
					this.begin(now);
			}
			else {
				this.high = this.txBit === 9 || !!(this.queue[0] & (1 << (this.txBit - 1)));
				this.txAt = this.txStart + Math.round((this.txBit + 1) * this.bit);
			}
		}
		this.observe(now, rx);
		return this.high !== before;
	}

	observe(now: number, rx: boolean | undefined) {
		// Verify the centre of the start and stop bits. An indeterminate
		// voltage at a sample cannot be silently decoded as a logical zero.
		if (now >= this.rxAt) {
			if (rx === undefined || (this.rxBit === 0 && rx) || (this.rxBit === 9 && !rx)) {
				this.errors++;
				this.rxAt = Infinity;
			}
			else if (this.rxBit === 9) {
				this.rxAt = Infinity;
				this.receive(this.data);
			}
			else {
				if (rx && this.rxBit > 0)
					this.data |= 1 << (this.rxBit - 1);
				this.rxAt = this.rxStart + Math.round((++this.rxBit + 0.5) * this.bit);
			}
		}
		else if (this.rxAt === Infinity && this.previous === true && rx === false) {
			this.rxStart = now;
			this.rxBit = this.data = 0;
			this.rxAt = now + Math.round(this.bit / 2);
		}
		if (rx !== undefined)
			this.previous = rx;
	}
}
