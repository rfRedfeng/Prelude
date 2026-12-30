interface Pins { SDA: number; SCL: number }

interface Decoded {
	sequence: number;
	simNs: string;
	protocol: 'i2c';
	address: number;
	ack: boolean;
	writeHex: string;
	readLen: number;
	responseHex: string;
	direction: 'read' | 'write';
	acks: boolean[];
	wordNs: number[][];
	truncated?: boolean;
}

const hex = (v: number) => v.toString(16).padStart(2, '0');

// One record per solved transition, both levels plus channel packed into
// the low three bits. Absolute cycle indices keep a paused viewport stable.
export class Capture {
	private ring: Float64Array;
	private mhz: number;
	private pins: Pins;
	private state = 3;
	edgeCount = 0;
	transactions = 0;
	frames: Decoded[] = [];
	private wordStart = 0;
	private bits = 0;
	private byte = 0;
	private active = false;
	private start = 0;
	private current?: Decoded;

	constructor(pins: Pins, capacity = 1048576, mhz = 160) {
		this.mhz = mhz;
		this.pins = pins;
		this.ring = new Float64Array(capacity);
	}

	initial(levels: number) { this.state = levels; }

	get first() { return Math.max(0, this.edgeCount - this.ring.length); }

	window(end = this.edgeCount, size = 512) {
		end = Math.max(Math.min(this.first + size, this.edgeCount), Math.min(Math.floor(end), this.edgeCount));
		const begin = Math.max(this.first, end - size);
		const edges = [];
		for (let i = begin; i < end; i++) {
			const v = this.ring[i % this.ring.length];
			const mask = v & 4 ? 2 : 1;
			edges.push({ pin: mask === 1 ? this.pins.SDA : this.pins.SCL, level: !!(v & mask), ns: String(Math.floor(v / 8) * 1000 / this.mhz), state: v & 3 });
		}
		return { begin, end, first: this.first, edges, total: this.edgeCount };
	}

	// Passive protocol decoder. Does not consult the firmware or sensor.
	sample(cycle: number, sda: boolean, scl: boolean) {
		const state = Number(sda) + Number(scl) * 2;
		const diff = state ^ this.state;
		if (!diff)
			return;
		for (const mask of [1, 2]) {
			if (diff & mask)
				this.ring[this.edgeCount++ % this.ring.length] = cycle * 8 + state + (mask === 2 ? 4 : 0);
		}
		this.state = state;
		if (diff === 1 && scl) {
			this.start = cycle;
			this.bits = this.byte = 0;
			this.active = !sda;
			this.current = undefined;
		}
		else if (this.active && (diff & 2) && scl) {
			if (!this.bits)
				this.wordStart = cycle;
			if (++this.bits <= 8) {
				this.byte = 2 * this.byte + Number(sda);
				return;
			}
			if (!this.current) {
				this.current = {
					sequence: ++this.transactions,
					simNs: String(this.start * 1000 / this.mhz),
					protocol: 'i2c',
					address: this.byte >> 1,
					ack: !sda,
					direction: this.byte & 1 ? 'read' : 'write',
					writeHex: '',
					readLen: 0,
					responseHex: '',
					acks: [!sda],
					wordNs: [],
				};
				this.frames.push(this.current);
				if (this.frames.length > 1024)
					this.frames.shift();
			}
			else if (this.current.acks.length <= 256) {
				const frame = this.current;
				const key = frame.direction === 'read' ? 'responseHex' : 'writeHex';
				frame[key] += (frame[key] ? ' ' : '') + hex(this.byte);
				if (key === 'responseHex')
					frame.readLen++;
				frame.acks.push(!sda);
			}
			else {
				this.current.truncated = true;
			}
			if (!this.current.truncated)
				this.current.wordNs.push([this.wordStart * 1000 / this.mhz, cycle * 1000 / this.mhz]);
			this.bits = this.byte = 0;
		}
	}

	record(startUs: number, durationMs: number) {
		return new Segment(this.edgeCount, this.state, this.mhz, startUs, durationMs, this.pins);
	}

	copy(segment: Segment, nowUs: number, stop = false) {
		if (segment.done)
			return;
		if (segment.next < this.first)
			throw new Error('采样缓存已覆盖');
		while (segment.next < this.edgeCount && !segment.done) {
			const record = this.ring[segment.next++ % this.ring.length];
			segment.add(Math.floor(record / 8), record & 3);
		}
		if (stop || nowUs >= segment.endUs)
			segment.finish(nowUs);
	}

	vcd(bounds?: { start: number; end: number; state: number }) {
		if (!this.edgeCount && !bounds)
			throw new Error('尚未采到边沿');
		const chunks = [
			`$timescale 1ps $end\n$scope module MCU $end\n`
			+ `$var wire 1 ! SDA_GPIO${this.pins.SDA} $end\n`
			+ `$var wire 1 " SCL_GPIO${this.pins.SCL} $end\n`
			+ `$upscope $end\n$enddefinitions $end\n$comment overwritten ${this.first} $end\n`,
		];
		let chunk = '';
		let prev = -1;
		if (bounds) {
			chunk = `#${Math.round(bounds.start * 1e6)}\n${bounds.state & 1}!\n${(bounds.state >> 1) & 1}"\n`;
			prev = bounds.start * this.mhz;
		}
		for (let i = this.first; i < this.edgeCount; i++) {
			const record = this.ring[i % this.ring.length];
			const stamp = Math.floor(record / 8);
			if (stamp !== prev)
				chunk += `#${BigInt(Math.round(stamp * 1e6 / this.mhz))}\n`;
			if (prev < 0 || !(record & 4))
				chunk += `${record & 1}!\n`;
			if (prev < 0 || (record & 4))
				chunk += `${(record >> 1) & 1}"\n`;
			prev = stamp;
			if (chunk.length >= 65536) {
				chunks.push(chunk);
				chunk = '';
			}
		}
		if (bounds)
			chunk += `#${Math.round(bounds.end * 1e6)}\n`;
		return new Blob([...chunks, chunk], { type: 'text/plain' });
	}

	get bus() {
		return this.frames.slice(-60).reverse().map(f =>
			`#${f.sequence}  ${(Number(f.simNs) / 1e6).toFixed(3)} ms  I²C 0x${hex(f.address)
			}${f.ack ? ' ACK ' : ' NACK '}${f.direction === 'read' ? '读 ' : '写 '}${f.responseHex || f.writeHex}`);
	}
}

// Single-shot acquisition is independent of the rolling display. Re-decode
// only transitions inside the interval, never borrow a prefix from an
// earlier transaction. Retain the initial level even on an idle bus.
export class Segment {
	next: number;
	startUs: number;
	endUs: number;
	done = false;
	full = false;
	private initial: number;
	private mhz: number;
	private data: number[] = [];
	private last: number;
	private decoder: Capture;
	constructor(begin: number, state: number, mhz: number, startUs: number, durationMs: number, pins: Pins) {
		this.next = begin;
		this.initial = this.last = state;
		this.mhz = mhz;
		this.startUs = startUs;
		this.endUs = startUs + durationMs * 1000;
		this.decoder = new Capture(pins, 131072, mhz);
		this.decoder.initial(state);
	}

	add(cycle: number, state: number) {
		if (cycle / this.mhz > this.endUs || state === this.last)
			return;
		this.last = state;
		this.data.push((cycle - Math.round(this.startUs * this.mhz)) * 4 + state);
		this.decoder.sample(cycle, !!(state & 1), !!(state & 2));
		if (this.data.length >= 65536) {
			this.full = true;
			this.finish(cycle / this.mhz);
		}
	}

	finish(nowUs: number) {
		this.endUs = Math.min(this.endUs, nowUs);
		this.done = true;
	}

	status() {
		return { start: this.startUs, end: this.endUs, done: this.done, full: this.full, count: this.data.length, mhz: this.mhz, initial: this.initial, frames: this.decoder.frames.length, total: this.decoder.transactions };
	}

	chunk(index: number) {
		if (this.done && Number.isSafeInteger(index) && index >= 0 && index <= 32)
			return { index, data: this.data.slice(index * 2048, (index + 1) * 2048), frames: this.decoder.frames.slice(index * 32, (index + 1) * 32) };
	}

	vcd() {
		return this.decoder.vcd({ start: this.startUs, end: this.endUs, state: this.initial });
	}
}
