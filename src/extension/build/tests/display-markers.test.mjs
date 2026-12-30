import assert from 'node:assert/strict';
import test from 'node:test';
import { SheetDisplays } from '../../src/sheet-displays.ts';
import { componentMarkers, displayMarkers } from '../../src/display-markers.ts';

const placement = { x: 50, y: 10, xx: 1, xy: 0, yx: 0, yy: -1 };
const frame = { uid: 'a', ref: 'SCREEN', width: 8, height: 1, pixels: [0x8F], on: true };

function sheet(overrides = {}, tab = 'target', positions = new Map([['a', placement]])) {
	const events = [], notices = [];
	const api = {
		generateIndicatorMarkers(marks, _, width, zoom, target) {
			events.push({ target, width, zoom, marks });
			return true;
		},
		removeIndicatorMarkers(target) {
			events.push({ clear: target });
			return true;
		},
		...overrides,
	};
	return { canvas: new SheetDisplays(tab, api, positions, text => notices.push(text)), events, notices };
}

test('图上单点与连续亮点旋转后仍在同一屏框内，尾字节填充位不越界', () => {
	const marks = displayMarkers({ ...frame, width: 7 }, { x: 50, y: 10, xx: 0, xy: -1, yx: -1, yy: 0 });
	assert.deepEqual(marks, [
		{ type: 'rectangle', left: 47.5, right: 52.5, top: 15.5, bottom: 4.5 },
		{ type: 'line', startX: 50, startY: 13.25, endX: 50, endY: 12.75 },
		{ type: 'line', startX: 50, startY: 9.25, endX: 50, endY: 6.75 },
	]);
});

test('仅变帧时重画，关屏擦除字形保留框，停机仅清理绘制过的目标页', async () => {
	const { canvas, events, notices } = sheet();
	await canvas.refresh(() => [frame]);
	await canvas.refresh(() => [{ ...frame, writes: 9 }], true);
	assert.equal(events.length, 1);
	assert.equal(events[0].marks.length, 3);
	assert.equal(events[0].target, 'target');
	assert.equal(events[0].zoom, false);
	await canvas.refresh(() => [{ ...frame, on: false }], true);
	assert.deepEqual(events[1], { clear: 'target' });
	assert.deepEqual(events[2].marks, [events[0].marks[0]]);
	await canvas.close();
	await canvas.close();
	await canvas.refresh(() => [frame], true);
	assert.equal(events.length, 4);
	assert.deepEqual(events[3], { clear: 'target' });
	assert.deepEqual(notices, []);
});

test('无唯一页签、缺少接口、画布拒绝或没有可用布局均不改图，静默保留双击路径', async () => {
	for (const [overrides, tab, positions] of [
		[{}, ''], [{ removeIndicatorMarkers: undefined }], [{ generateIndicatorMarkers: () => false }],
		[{}, 'target', new Map()],
	]) {
		const { canvas, events, notices } = sheet(overrides, tab, positions);
		await canvas.refresh(() => [frame], true);
		await canvas.refresh(() => [frame], true);
		await canvas.close();
		assert.deepEqual(events, []);
		assert.deepEqual(notices, []);
	}
});

test('关闭图页时等待未完成的首帧再清除，不落到当前焦点页', async () => {
	const pending = Promise.withResolvers();
	const { canvas, events } = sheet({ generateIndicatorMarkers: () => pending.promise });
	const draw = canvas.refresh(() => [frame]);
	const closing = canvas.close();
	assert.deepEqual(events, []);
	pending.resolve(true);
	await Promise.all([draw, closing]);
	assert.deepEqual(events, [{ clear: 'target' }]);
});

test('清理失败停止叠帧，退出时重试同一页', async () => {
	let remove = 0;
	const { canvas, events, notices } = sheet({ removeIndicatorMarkers: () => ++remove > 1 });
	await canvas.refresh(() => [frame]);
	await canvas.refresh(() => [{ ...frame, pixels: [2] }], true);
	await canvas.refresh(() => [frame], true);
	assert.equal(events.length, 1);
	assert.equal(notices.length, 1);
	await canvas.close();
	assert.equal(remove, 2);
});

test('componentMarkers 按真实 LED 电流和开关通断绘制 line 指示，停机和断开时清除', async () => {
	const board = {
		leds: [{ uid: 'led1', ref: 'LED1', x: 100, y: 200, pins: [] }],
		switches: [{ uid: 'sw1', ref: 'SW1', x: 300, y: 200, pins: [{ number: '1', x: 280, y: 200 }, { number: '3', x: 320, y: 200 }] }],
	};
	const off = componentMarkers(board, { state: { currents: new Map([['led1', 0]]) }, closed: new Set() });
	assert.equal(off.marks.length, 0);

	const on = componentMarkers(board, { state: { currents: new Map([['led1', 3.5]]) }, closed: new Set(['sw1']) });
	assert.equal(on.marks.length, 9);
	assert.ok(on.marks.every(m => m.type === 'line'));
	assert.ok(on.marks.some(m => m.startX === 280 && m.endX === 320));
	assert.notEqual(on.key, off.key);

	const switchOnly = componentMarkers(board, { state: { currents: new Map([['led1', 3.5]]) }, closed: new Set(['sw1']) }, { leds: false, switches: true });
	assert.equal(switchOnly.marks.length, 1);
	assert.equal(switchOnly.marks[0].type, 'line');
	assert.equal(switchOnly.marks[0].startX, 280);
	assert.equal(switchOnly.marks[0].endX, 320);

	const { canvas, events } = sheet({}, 'target', new Map());
	canvas.bindRun('run-1');
	await canvas.refresh(() => [], true, 'run-1', 1, () => on);
	assert.equal(events.length, 1);
	assert.equal(events[0].marks.length, 9);
	// Stale runId ignored.
	await canvas.refresh(() => [], true, 'run-old', 2, () => off);
	assert.equal(events.length, 1);
	// Clearing to zero marks removes previous overlay.
	await canvas.refresh(() => [], true, 'run-1', 2, () => off);
	assert.deepEqual(events[1], { clear: 'target' });
});
