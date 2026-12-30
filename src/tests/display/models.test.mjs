import assert from 'node:assert/strict';
import test from 'node:test';
import { Ssd1306 } from '../../core/devices/ssd1306.ts';
import { Lcd1602 } from '../../core/devices/lcd1602.ts';
import { lcdGlyph } from '../../core/devices/lcd-font.ts';

function write(chip, ...bytes) {
	chip.begin();
	for (const byte of bytes) chip.write(byte);
}

function pixel(frame, x, y) {
	return !!(frame.pixels[y * Math.ceil(frame.width / 8) + (x >> 3)] & (128 >> (x & 7)));
}

function lit(chip) {
	const frame = chip.snapshot();
	const result = [];
	for (let y = 0; y < frame.height; y++) {
		for (let x = 0; x < frame.width; x++)
			if (pixel(frame, x, y)) result.push([x, y]);
	}
	return result;
}

test('SSD1306 · 复位为页寻址，位 0 在页首，列地址回绕不换页', () => {
	const chip = new Ssd1306();
	write(chip, 0, 0xB2, 0x17, 0x0F);
	write(chip, 0x40, 0x81, 0x08);
	assert.equal(chip.snapshot().on, false);
	assert.deepEqual(lit(chip), []);
	write(chip, 0, 0xAF);
	assert.deepEqual(lit(chip), [[127, 16], [0, 19], [127, 23]]);
	const frame = chip.snapshot();
	assert.deepEqual([frame.width, frame.height, frame.pixels.length], [128, 64, 1024]);
	assert.equal(frame.pixels[16 * 16 + 15], 1);
	assert.equal(frame.pixels[19 * 16], 128);
	frame.pixels.fill(0);
	write(chip, 0x40);
	assert.equal(lit(chip).length, 3);
	assert.deepEqual(new Ssd1306().snapshot().pixels, frame.pixels);
});

test('SSD1306 · Co 控制切换及跨事务参数，水平和垂直窗口分别回绕', () => {
	for (const mode of [0, 1]) {
		const chip = new Ssd1306();
		write(chip, 0x80, 0x20, 0x80, mode, 0, 0x21, 10);
		write(chip, 0, 11, 0x22, 1, 2);
		write(chip, 0x80, 0xAF, 0xC0, 1, 0x40, 2, 4, 8);
		const expected = mode ? [[10, 8], [11, 10], [10, 17], [11, 19]] : [[10, 8], [11, 9], [10, 18], [11, 19]];
		assert.deepEqual(lit(chip), expected);
		write(chip, 0x40, 0);
		assert.deepEqual(lit(chip), expected.slice(1));
		assert.deepEqual(chip.snapshot().warnings, []);
	}
});

test('SSD1306 · 标准初始化参数不当指令执行，改变扫描方向和起点不改写显存', () => {
	const chip = new Ssd1306();
	write(chip, 0, 0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0, 0x40, 0x8D, 0x14,
		0xDA, 0x12, 0x81, 0xAF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0x2E);
	assert.equal(chip.snapshot().on, false);
	write(chip, 0, 0xAF);
	write(chip, 0x40, 1);
	assert.deepEqual(lit(chip), [[0, 0]]);
	write(chip, 0, 0xA1, 0xC8);
	assert.deepEqual(lit(chip), [[127, 63]]);
	write(chip, 0, 0xA0, 0xC0, 0x41);
	assert.deepEqual(lit(chip), [[0, 63]]);
	write(chip, 0, 0x40, 0xD3, 8);
	assert.deepEqual(lit(chip), [[0, 56]]);
	write(chip, 0, 0xD3, 0, 0xA7);
	assert.equal(chip.snapshot().pixels[0], 127);
	write(chip, 0, 0xA6, 0xA5);
	assert.ok(chip.snapshot().pixels.every(n => n === 255));
	write(chip, 0, 0xAE);
	assert.deepEqual(lit(chip), []);
	write(chip, 0, 0xAF, 0xA4);
	assert.deepEqual(lit(chip), [[0, 0]]);
	assert.deepEqual(chip.snapshot().warnings, []);
});

test('SSD1306 · 仅解码已建模命令，滚动时显式说明局限', () => {
	const chip = new Ssd1306();
	write(chip, 0, 0x26, 0, 0, 0, 7, 0, 255, 0x2F, 0xAF);
	assert.match(chip.snapshot().warnings.join(' '), /滚动/);
	assert.deepEqual(lit(chip), []);
});

function panel() {
	const chip = new Lcd1602();
	function latch(nibble, rs = 0) {
		const low = (nibble << 4) | 8 | rs;
		// Each PCF8574 write is a separate I²C transaction.
		write(chip, low);
		write(chip, low | 4);
		write(chip, low);
	}
	function send(value, rs) {
		latch(value >> 4, rs);
		latch(value & 15, rs);
	}
	const cmd = n => send(n, 0);
	const data = n => send(n, 1);
	const text = str => { for (const c of str) data(c.charCodeAt(0)); };
	for (const part of [3, 3, 3, 2]) latch(part);
	for (const byte of [0x28, 0x08, 1, 6, 0x0C]) cmd(byte);
	return { chip, cmd, data, text };
}

test('LCD1602 · 使能下降沿分两次锁存，背光、显示和清屏各自独立', () => {
	const { chip, cmd, text } = panel();
	text('Hi!');
	cmd(0xC0);
	text('GPIO');
	write(chip, 0, 1, 3, 0);
	const frame = chip.snapshot();
	assert.deepEqual([frame.width, frame.height, frame.pixels.length], [96, 18, 216]);
	assert.deepEqual(frame.lines, ['Hi!'.padEnd(16), 'GPIO'.padEnd(16)]);
	assert.equal(frame.backlight, false);
	assert.ok(pixel(frame, 0, 0));
	assert.ok(pixel(frame, 4, 0));
	assert.ok(!pixel(frame, 5, 0));
	assert.ok(pixel(frame, 1, 9));
	assert.deepEqual(frame.warnings, []);
	cmd(8);
	assert.deepEqual(lit(chip), []);
	assert.equal(chip.snapshot().backlight, true);
	cmd(12);
	assert.deepEqual(chip.snapshot().pixels, frame.pixels);
	cmd(1);
	assert.deepEqual(lit(chip), []);
	assert.deepEqual(chip.snapshot().lines, [' '.repeat(16), ' '.repeat(16)]);
});

test('LCD1602 · 双行地址、移位与光标下划线，隐藏字符移入可见窗口', () => {
	const { chip, cmd, text } = panel();
	cmd(0x80 + 15);
	text('AB');
	assert.equal(chip.snapshot().lines[0].at(-1), 'A');
	cmd(0x18);
	assert.equal(chip.snapshot().lines[0].slice(-2), 'AB');
	cmd(2);
	assert.equal(chip.snapshot().lines[0].at(-1), 'A');
	cmd(0x80 + 39);
	text('XY');
	assert.equal(chip.snapshot().lines[1][0], 'Y');
	cmd(4);
	cmd(0xC0);
	text('ZQ');
	cmd(0x80 + 39);
	cmd(0x14);
	cmd(0x0E);
	assert.equal(chip.snapshot().lines[1][0], 'Z');
	assert.ok(pixel(chip.snapshot(), 4, 16));
	cmd(0x0C);
	assert.ok(!pixel(chip.snapshot(), 4, 16));
	cmd(1);
	cmd(7);
	text('A');
	assert.deepEqual(lit(chip), []);
	cmd(0x1C);
	assert.equal(chip.snapshot().lines[0][0], 'A');
});

test('LCD1602 · 自定义 5×8 字形和别名，修改 CGRAM 即更新已写入字符', () => {
	const { chip, cmd, data } = panel();
	cmd(0x40 + 3 * 8);
	for (const row of [16, 0, 0, 0, 0, 0, 0, 1]) data(row);
	cmd(0x80);
	data(3);
	data(11);
	assert.deepEqual(lit(chip), [[0, 0], [6, 0], [4, 7], [10, 7]]);
	cmd(0x40 + 3 * 8);
	data(0);
	assert.deepEqual(lit(chip), [[4, 7], [10, 7]]);
	cmd(1);
	data(3);
	assert.deepEqual(lit(chip), [[4, 7]]);
});

test('LCD1602 · 可打印 ASCII 字形、度号与未建模字库的可见提示', () => {
	for (let code = 33; code < 127; code++) {
		const glyph = lcdGlyph(String.fromCharCode(code));
		assert.notDeepEqual(glyph, lcdGlyph('□'));
		assert.equal(glyph.length, 7);
		assert.ok(glyph.some(row => row > 0));
		assert.ok(glyph.every(row => Number.isInteger(row) && row >= 0 && row <= 31));
	}
	const { chip, data } = panel();
	data(0xDF);
	data(0xFF);
	data(0xAA);
	assert.equal(chip.snapshot().lines[0].slice(0, 3), '°█□');
	assert.match(chip.snapshot().warnings.join(' '), /字库/);
});
