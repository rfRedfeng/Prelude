import { characters } from './serial.mjs';
import { frame, hexByte, word } from './result.mjs';

export const uart = {
	id: 'uart',
	label: 'UART · 8N1',
	channels: [{ key: 'x', label: 'RX' }],
	settings: [{ key: 'baud', label: '波特率', initial: 115200, min: 50, max: 10000000, error: '请核对波特率' }],
	decode: decodeUart,
};

function decodeUart(rows, end, { x, baud }, level) {
	const result = [];
	const period = 1e12 / baud;
	for (const { a, b, value, stop, valid } of characters(rows, end, row => level(row, x), baud, '8N1')) {
		if (!valid) continue;
		result.push(frame(a, b, uart.label, hexByte(value), stop ? '停止位正常' : '帧错误',
			[word(a + period, a + 9 * period, hexByte(value), stop)]));
	}
	return result;
}
