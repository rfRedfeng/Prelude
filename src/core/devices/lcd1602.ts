import { lcdGlyph } from './lcd-font.ts';

// Hitachi HD44780U Rev 0.0, two 40-character DDRAM rows with a 16-cell
// window. This backpack connects P0..P3 to RS, R/W, E, backlight and
// P4..P7 to D4..D7. This routing is specific to the selected board.
const RS = 1, RW = 2, E = 4, BL = 8;
const blank = 32;
const wrap = (column: number) => (column + 40) % 40;

function symbol(code: number) {
	if (code >= 32 && code <= 126)
		return String.fromCharCode(code);
	if (code === 0xDF)
		return '°';
	if (code === 0xFF)
		return '█';
	return code < 16 ? '▣' : '□';
}

export class Lcd1602 {
	readonly kind = 'lcd';
	private ddram = new Uint8Array(128).fill(blank);
	private cgram = new Uint8Array(64);
	private custom = false;
	private address = 0;
	private offset = 0;
	private direction = 1;
	private autoShift = false;
	private on = false;
	private cursor = false;
	private blink = false;
	private fourBit = false;
	private high?: number;
	private port = BL;

	get supplyUa() {
		return (this.on ? 1200 : 100) + (this.port & BL ? 15000 : 0);
	}
	private warnings = new Set<string>();

	// A stop between PCF8574 writes does not reset E or the nibble latch.
	begin() {}

	write(byte: number) {
		const prev = this.port;
		this.port = byte;
		if (!(prev & E) || (byte & E))
			return;
		if (prev & RW) {
			this.warnings.add('LCD1602 未建模忙标志及数据读回');
			this.high = undefined;
			return;
		}
		// At power-on the controller accepts a single function-set nibble
		// per pulse. The usual reset is three 0x3 strobes followed by 0x2.
		if (!this.fourBit) {
			if (!(prev & RS) && (prev >> 4) === 2)
				this.fourBit = true;
			return;
		}
		if (this.high === undefined) {
			this.high = prev;
			return;
		}
		const high = this.high;
		this.high = undefined;
		if ((prev ^ high) & RS) {
			this.warnings.add('LCD1602 半字节之间 RS 改变');
			return;
		}
		const value = (high & 0xF0) | (prev >> 4);
		if (high & RS)
			this.store(value);
		else this.command(value);
	}

	private move(step: number) {
		if (this.custom)
			this.address = (this.address + step) & 63;
		else if (step === 1 && (this.address & 63) === 39)
			this.address = (this.address ^ 64) & 64;
		else if (step === -1 && (this.address & 63) === 0)
			this.address = ((this.address ^ 64) & 64) + 39;
		else this.address = (this.address + step) & 127;
	}

	private store(byte: number) {
		if (this.custom) {
			this.cgram[this.address] = byte & 31;
		}
		else {
			this.ddram[this.address] = byte;
			if (this.autoShift)
				this.offset = wrap(this.offset + this.direction);
		}
		this.move(this.direction);
	}

	private command(value: number) {
		if (value & 0x80) {
			this.custom = false;
			this.address = value & 127;
			if ((this.address & 63) >= 40)
				this.warnings.add('LCD1602 DDRAM 地址超出双行范围');
		}
		else if (value & 0x40) {
			this.custom = true;
			this.address = value & 63;
		}
		else if (value & 0x20) {
			this.fourBit = !(value & 0x10);
			if (this.fourBit && (value & 12) !== 8)
				this.warnings.add('LCD1602 只模拟双行 5×8 模式');
		}
		else if (value & 0x10) {
			const step = value & 4 ? 1 : -1;
			if (value & 8)
				this.offset = wrap(this.offset - step);
			else this.move(step);
		}
		else if (value & 8) {
			this.on = !!(value & 4);
			this.cursor = !!(value & 2);
			this.blink = !!(value & 1);
		}
		else if (value & 4) {
			this.direction = value & 2 ? 1 : -1;
			this.autoShift = !!(value & 1);
		}
		else if (value) {
			if (value === 1) {
				this.ddram.fill(blank);
				this.direction = 1;
			}
			this.custom = false;
			this.address = this.offset = 0;
		}
	}

	snapshot() {
		const pixels = Array<number>(12 * 18).fill(0);
		const lines = ['', ''];
		const warnings = new Set(this.warnings);
		if (this.blink)
			warnings.add('LCD1602 快照不含定时闪烁');
		for (let row = 0; row < 2; row++) {
			for (let col = 0; col < 16; col++) {
				const addr = row * 64 + wrap(this.offset + col);
				const code = this.on ? this.ddram[addr] : blank;
				const char = symbol(code);
				if (char === '□')
					warnings.add('LCD1602 字库外字符用空框代替');
				lines[row] += char;
				const glyph = code < 16 ? this.cgram.subarray((code & 7) * 8, (code & 7) * 8 + 8) : lcdGlyph(char);
				const cursor = this.on && this.cursor && !this.custom && this.address === addr;
				for (let y = 0; y < 8; y++) {
					const dots = cursor && y === 7 ? 31 : glyph[y] ?? 0;
					for (let x = 0; x < 5; x++) {
						if (!(dots & (16 >> x)))
							continue;
						const px = col * 6 + x;
						pixels[(row * 9 + y) * 12 + (px >> 3)] |= 128 >> (px & 7);
					}
				}
			}
		}
		return { width: 96, height: 18, on: this.on, backlight: !!(this.port & BL), lines, pixels, warnings: [...warnings] };
	}
}
