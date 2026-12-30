import assert from 'node:assert/strict';
import test from 'node:test';
import { DisplayWindow } from '../../src/display-window.ts';
import { SheetDisplays } from '../../src/sheet-displays.ts';

const oled = { uid: 'x', ref: 'U5', kind: 'oled', width: 8, height: 1, pixels: [0xAC], on: true, writes: 100 };
const lcd = { ...oled, uid: 'y', ref: 'U8', kind: 'lcd', backlight: true };
const placement = { x: 45, y: 0, xx: 1, xy: 0, yx: 0, yy: -1 };
function setup(t, { tab = 'sim', accept = () => false, positions = ['x', 'y'], open = () => true } = {}) {
	const state = { opens: [], closes: [], messages: [], warnings: [], paints: [], clears: [], subscriptions: new Map() };
	const prev = globalThis.eda;
	t.after(() => { globalThis.eda = prev; });
	globalThis.eda = {
		sys_Window: { getViewportSize: () => ({ width: 1400, height: 820 }) },
		sys_IFrame: {
			openIFrame(path, width, height, id, options) {
				state.opens.push({ path, width, height, id, options });
				return open();
			},
			closeIFrame(id) { state.closes.push(id); return true; },
		},
		sys_MessageBus: {
			subscribe(topic, callback) {
				state.subscriptions.set(topic, callback);
				return { cancel: () => state.subscriptions.delete(topic) };
			},
			publish(topic, data) {
				assert.equal(topic, 'esp-cosim-displays-v1');
				state.messages.push(data.frames);
			},
		},
	};
	const api = {
		generateIndicatorMarkers(...args) { state.paints.push(args.at(-1)); return accept(); },
		removeIndicatorMarkers(target) { state.clears.push(target); return true; },
	};
	state.canvas = new SheetDisplays(tab, api, new Map(positions.map(id => [id, placement])),
		text => state.warnings.push(text), new DisplayWindow());
	return state;
}

test('多页无标签时完全不调用画布，双屏共用一个浮框，迟到的订阅者也能拿到静态首帧', async (t) => {
	const s = setup(t, { tab: '' });
	const pair = [oled, lcd];
	await s.canvas.refresh(() => [], true);
	assert.equal(s.opens.length, 0);
	await s.canvas.refresh(() => pair, true);
	const [{ path, id, width, height, options }] = s.opens;
	assert.deepEqual([path, width, height, options.grayscaleMask], ['/iframe/displays.html', 272, 236, false]);
	s.subscriptions.get('esp-cosim-displays-ready-v1')('ready');
	await s.canvas.refresh(() => [{ ...oled, writes: 102 }, lcd], true);
	const next = [oled, { ...lcd, backlight: false }];
	await s.canvas.refresh(() => next, true);
	assert.deepEqual(s.messages, [pair, pair, next]);
	assert.equal(s.opens.length, 1);
	await s.canvas.close();
	await s.canvas.close();
	assert.deepEqual(s.closes, [id]);
	assert.equal(s.subscriptions.size, 0);
	assert.deepEqual([s.warnings, s.paints, s.clears], [[], [], []]);
});

test('有页签但宿主拒绝、抛错或空间不足时仅尝试一次，手动关闭不再重开', async (t) => {
	for (const config of [{}, { accept: () => { throw Error('unsupported'); } }, { positions: ['x'] }]) {
		const s = setup(t, config);
		await s.canvas.refresh(() => [oled, lcd], true);
		await s.canvas.refresh(() => [{ ...oled, pixels: [1] }, lcd], true);
		assert.deepEqual(s.paints, config.positions ? [] : ['sim']);
		assert.equal(s.messages.length, 2);
		s.opens[0].options.buttonCallbackFn('close');
		await s.canvas.refresh(() => assert.fail('窗口已被关闭'), true);
		await s.canvas.close();
		assert.equal(s.opens.length, 1);
		assert.equal(s.subscriptions.size, 0);
		assert.deepEqual([s.warnings, s.clears, s.closes], [[], [], []]);
	}
});

test('支持画布就不弹窗，停机仅清除曾绘制的页签', async (t) => {
	const s = setup(t, { accept: () => true });
	await s.canvas.refresh(() => [oled, lcd], true);
	await s.canvas.refresh(() => [oled, { ...lcd, backlight: false }], true);
	await s.canvas.close();
	assert.deepEqual([s.paints, s.clears], [['sim'], ['sim']]);
	assert.equal(s.subscriptions.size, 0);
	assert.deepEqual([s.opens, s.warnings, s.closes], [[], [], []]);
});

test('窗口也被拒绝时保留双击详情路径，不泄漏订阅', async (t) => {
	const s = setup(t, { open: () => false });
	await s.canvas.refresh(() => [oled], true);
	await s.canvas.refresh(() => [oled], true);
	await s.canvas.close();
	assert.equal(s.opens.length, 1);
	assert.equal(s.subscriptions.size, 0);
	assert.equal(s.warnings.length, 1);
	assert.match(s.warnings[0], /双击/);
});

test('停机等待窗口打开，之后清理本次窗口和总线订阅', async (t) => {
	const opened = Promise.withResolvers();
	const starting = Promise.withResolvers();
	const s = setup(t, { tab: '', open: () => { starting.resolve(); return opened.promise; } });
	const task = s.canvas.refresh(() => [lcd]);
	await starting.promise;
	const closing = s.canvas.close();
	opened.resolve(true);
	await Promise.all([task, closing]);
	assert.deepEqual(s.closes, [s.opens[0].id]);
	assert.equal(s.subscriptions.size, 0);
});
