import assert from 'node:assert/strict';
import test from 'node:test';
import { SheetDisplays } from '../../src/sheet-displays.ts';
import { displayMarkers } from '../../src/display-markers.ts';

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

test('无唯一页签、缺少接口、画布拒绝或没有可用布局均不改图，提示一次后保留双击路径', async () => {
	for (const [overrides, tab, positions] of [
		[{}, ''], [{ removeIndicatorMarkers: undefined }], [{ generateIndicatorMarkers: () => false }],
		[{ generateIndicatorMarkers: async () => { throw Error('SDK error'); } }], [{}, 'target', new Map()],
	]) {
		const { canvas, events, notices } = sheet(overrides, tab, positions);
		await canvas.refresh(() => [frame], true);
		await canvas.refresh(() => [frame], true);
		await canvas.close();
		assert.deepEqual(events, []);
		assert.equal(notices.length, 1);
		assert.match(notices[0], /双击/);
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
