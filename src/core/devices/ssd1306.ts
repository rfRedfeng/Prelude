// Solomon Systech SSD1306 Rev 1.1, §§8.1.5, 9 and 10.
// Parameter bytes may arrive in another I²C transfer. The control byte
// belongs to a transfer, but partial commands belong to the controller.
const parameters = new Map([
	[0x20, 1], [0x21, 2], [0x22, 2], [0x26, 6], [0x27, 6], [0x29, 5], [0x2A, 5],
	[0x81, 1], [0x8D, 1], [0xA3, 2], [0xA8, 1], [0xD3, 1], [0xD5, 1], [0xD9, 1], [0xDA, 1], [0xDB, 1],
]);

const bits = Uint8Array.from({ length: 256 }, (_, i) => i.toString(2).replace(/0/g, '').length);

export class Ssd1306 {
	private lit = 0;
	private partialCount?: number;

	get supplyUa() {
		if (!this.on) return 10;
		// Use the visible rows for multiplexed panels, O(1) for full frames.
		const count = this.rows === 64
			? (this.entire ? 8192 : this.inverse ? 8192 - this.lit : this.lit)
			: (this.partialCount ??= this.snapshot().pixels.reduce((n, byte) => n + bits[byte], 0));
		return 1000 + 24000 * count / 8192;
	}

	readonly kind = 'oled';
	private ram = new Uint8Array(128 * 8);
	private control = true;
	private data = false;
	private continuation = false;
	private command = 0;
	private args: number[] = [];
	private needed = 0;
	private mode = 2;
	private column = 0;
	private page = 0;
	private left = 0;
	private right = 127;
	private top = 0;
	private bottom = 7;
	private on = false;
	private inverse = false;
	private entire = false;
	private remap = false;
	private reverse = false;
	private start = 0;
	private offset = 0;
	private rows = 64;
	private warnings = new Set<string>();

	begin() {
		this.control = true;
	}

	write(byte: number) {
		this.partialCount = undefined;
		if (this.control) {
			this.continuation = !!(byte & 0x80);
			this.data = !!(byte & 0x40);
			this.control = false;
			if (byte & 0x3F)
				this.warnings.add('SSD1306 控制字节保留位非零');
			return;
		}
		this.control = this.continuation;
		if (this.data) {
			this.store(byte);
			return;
		}
		if (!this.needed) {
			this.command = byte;
			this.args = [];
			this.needed = parameters.get(byte) ?? 0;
		}
		else {
			this.args.push(byte);
			this.needed--;
		}
		if (!this.needed)
			this.execute(this.command, this.args);
	}

	private store(byte: number) {
		const index = this.page * 128 + this.column;
		this.lit += bits[byte] - bits[this.ram[index]];
		this.ram[index] = byte;
		if (this.mode === 2) {
			this.column = (this.column + 1) & 127;
		}
		else if (this.mode === 0) {
			if (++this.column > this.right) {
				this.column = this.left;
				if (++this.page > this.bottom)
					this.page = this.top;
			}
		}
		else if (++this.page > this.bottom) {
			this.page = this.top;
			if (++this.column > this.right)
				this.column = this.left;
		}
	}

	private execute(cmd: number, [a, b]: number[]) {
		if (cmd <= 0x1F || (cmd >= 0xB0 && cmd <= 0xB7)) {
			if (this.mode !== 2)
				return;
			if (cmd >= 0xB0)
				this.page = cmd & 7;
			else if (cmd >= 0x10)
				this.column = ((cmd & 7) << 4) | (this.column & 15);
			else this.column = (this.column & 0x70) | cmd;
		}
		else if (cmd === 0x20) {
			if ((a & 3) === 3)
				this.warnings.add('SSD1306 未定义的寻址方式');
			else this.mode = a & 3;
		}
		else if (cmd === 0x21 || cmd === 0x22) {
			const mask = cmd === 0x21 ? 127 : 7;
			if ((a & mask) > (b & mask)) {
				this.warnings.add('SSD1306 寻址窗口起点大于终点');
			}
			else if (cmd === 0x21) {
				this.column = this.left = a & mask;
				this.right = b & mask;
			}
			else {
				this.page = this.top = a & mask;
				this.bottom = b & mask;
			}
		}
		else if (cmd >= 0x40 && cmd <= 0x7F)
			this.start = cmd & 63;
		else if (cmd === 0xA0 || cmd === 0xA1)
			this.remap = cmd === 0xA1;
		else if (cmd === 0xA4 || cmd === 0xA5)
			this.entire = cmd === 0xA5;
		else if (cmd === 0xA6 || cmd === 0xA7)
			this.inverse = cmd === 0xA7;
		else if (cmd === 0xA8) {
			if ((a & 63) < 15)
				this.warnings.add('SSD1306 无效的扫描行数');
			else this.rows = (a & 63) + 1;
		}
		else if (cmd === 0xAE || cmd === 0xAF)
			this.on = cmd === 0xAF;
		else if (cmd === 0xC0 || cmd === 0xC8)
			this.reverse = cmd === 0xC8;
		else if (cmd === 0xD3)
			this.offset = a & 63;
		else if (cmd === 0x2F)
			this.warnings.add('SSD1306 硬件滚动未建模');
		// Consume timing, charge pump and contrast parameters without
		// treating them as commands. This panel models monochrome pixels.
		else if (!parameters.has(cmd) && cmd !== 0x2E && cmd !== 0xE3)
			this.warnings.add(`SSD1306 未建模命令 0x${cmd.toString(16).toUpperCase()}`);
	}

	snapshot() {
		// Physical origin is SEG0, COM0. The host receives row-major
		// pixels, MSB at the left, never a mutable view of controller RAM.
		const pixels = Array<number>(1024).fill(0);
		if (this.on) {
			for (let y = 0; y < 64; y++) {
				const scan = ((this.reverse ? this.rows - 1 - y : y) + this.offset) & 63;
				if (scan >= this.rows)
					continue;
				const row = (scan + this.start) & 63;
				const base = (row >> 3) * 128;
				const mask = 1 << (row & 7);
				for (let x = 0; x < 128; x++) {
					const lit = !!(this.ram[base + (this.remap ? 127 - x : x)] & mask);
					if (this.entire || lit !== this.inverse)
						pixels[y * 16 + (x >> 3)] |= 0x80 >> (x & 7);
				}
			}
		}
		return { width: 128, height: 64, on: this.on, pixels, warnings: [...this.warnings] };
	}
}
