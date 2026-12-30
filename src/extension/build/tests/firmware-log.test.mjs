import assert from 'node:assert/strict';
import test from 'node:test';
import { FirmwareLog } from '../../src/firmware-log.ts';

test('ESP-IDF 文本日志按行合并，颜色可跨分块，保留级别、时间、TAG 和原始串口', () => {
	const log = new FirmwareLog();
	const raw = '\x1B[0;31mE (123) i2c.master: error\x1B[0m\r\nprintf: ready\nI (22:01:02.911) app: 读数\nW (7) flash: warn\nD (8) app: debug\nV (9) app: verbose';
	for (const c of raw)
		log.append(c);
	assert.equal(log.lines.length, 4);
	log.flush();
	assert.equal(log.raw, raw);
	assert.deepEqual(log.lines, ['E (123) i2c.master: error', 'I (22:01:02.911) app: 读数', 'W (7) flash: warn', 'D (8) app: debug', 'V (9) app: verbose']);
});
test('printf 不挤掉 ESP 日志，连续输出有界，新会话没有旧日志', () => {
	const log = new FirmwareLog();
	log.append(`I (0) boot: start\n${'X'.repeat(90000)}\n`);
	assert.equal(log.raw.length, 65536);
	assert.deepEqual(log.lines, ['I (0) boot: start']);
	for (let n = 0; n < 513; n++)
		log.append(`I (${n}) app: line\n`);
	assert.equal(log.lines.length, 512);
	assert.equal(log.dropped, 2);
	assert.deepEqual(new FirmwareLog().snapshot(), { lines: [], dropped: 0 });
});
