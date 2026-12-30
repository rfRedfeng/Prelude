import assert from 'node:assert/strict';
import test from 'node:test';
import { DisplayWindow } from '../../src/display-window.ts';
import { SheetDisplays } from '../../src/sheet-displays.ts';

const oled = { uid: 'x', ref: 'U5', kind: 'oled', width: 8, height: 1, pixels: [0xAC], on: true, writes: 100 };
const lcd = { ...oled, uid: 'y', ref: 'U8', kind: 'lcd', backlight: true };
const placement = { x: 45, y: 0, xx: 1, xy: 0, yx: 0, yy: -1 };
const topic = slot => `esp-cosim-display-v2-${slot}`;
const ready = slot => `esp-cosim-display-ready-v2-${slot}`;

function setup(t, { tab = 'sim', accept = () => false, positions = ['x', 'y'], open = () => true } = {}) {
	const state = { opens: [], closes: [], messages: [], warnings: [], paints: [], clears: [], subscriptions: new Map() };
	const prev = globalThis.eda;
	t.after(() => { globalThis.eda = prev; });
	globalThis.eda = {
		sys_Window: { getViewportSize: () => ({ width: 1400, height: 820 }) },
		sys_IFrame: {
			openIFrame(path, width, height, id, options) {
				state.opens.push({ path, width, height, id, options });
				return open(path);
			},
			closeIFrame(id) { state.closes.push(id); return true; },
		},
		sys_MessageBus: {
			subscribe(topic, callback) {
				state.subscriptions.set(topic, callback);
				return { cancel: () => state.subscriptions.delete(topic) };
			},
			publish(channel, frame) { state.messages.push([channel, frame]); },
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

test('多页无标签时不调用画布，每块屏幕独占一个窗口和首帧订阅', async (t) => {
	const s = setup(t, { tab: '' });
	const pair = [oled, lcd];
	await s.canvas.refresh(() => [], true);
	assert.equal(s.opens.length, 0);
	await s.canvas.refresh(() => pair, true);
	assert.equal(s.opens.length, 2);
	const [a, b] = s.opens;
	assert.notEqual(a.id, b.id);
	assert.deepEqual(s.opens.map(w => [w.path, w.width, w.height, w.options.grayscaleMask]), [
		['/iframe/displays.html', 272, 158, false],
		['/dist/display-1.html', 272, 78, false],
	]);
	assert.ok(a.options.title.includes(oled.ref));
	assert.ok(b.options.title.includes(lcd.ref));
	const outside = (left, right) => left.options.x + left.width <= right.options.x
		|| left.options.y + left.height <= right.options.y;
	assert.ok(outside(a, b) || outside(b, a), '首次打开时两块屏幕不应互相遮挡');
	assert.deepEqual(s.messages.splice(0), [[topic(0), oled], [topic(1), lcd]]);
	s.subscriptions.get(ready(0))('ready');
	assert.deepEqual(s.messages.splice(0), [[topic(0), oled]]);
	await s.canvas.refresh(() => [{ ...oled, writes: 102 }, lcd], true);
	const dimmed = { ...lcd, backlight: false };
	await s.canvas.refresh(() => [oled, dimmed], true);
	assert.deepEqual(s.messages.splice(0), [[topic(1), dimmed]]);
	s.subscriptions.get(ready(1))('ready');
	assert.deepEqual(s.messages, [[topic(1), dimmed]]);
	assert.equal(s.opens.length, 2);
	await s.canvas.close();
	await s.canvas.close();
	assert.deepEqual(s.closes.sort(), [a.id, b.id].sort());
	assert.equal(s.subscriptions.size, 0);
	assert.deepEqual([s.warnings, s.paints, s.clears], [[], [], []]);
});

test('同型号屏幕按 UID 绑定，帧顺序改变和关闭一屏不干扰另一屏', async (t) => {
	const s = setup(t, { tab: '' });
	const other = { ...oled, uid: 'y', ref: 'U6', pixels: [5] };
	const first = { ...oled, pixels: [6] };
	const second = { ...other, pixels: [7] };
	await s.canvas.refresh(() => [oled, other], true);
	await s.canvas.refresh(() => [second, first], true);
	for (const [slot, frames] of [[0, [oled, first]], [1, [other, second]]]) {
		const messages = s.messages.filter(([channel]) => channel === topic(slot));
		assert.deepEqual(messages.map(([, frame]) => frame), frames);
	}
	s.messages.length = 0;
	const [a, b] = s.opens;
	await a.options.buttonCallbackFn('close');
	assert.deepEqual([...s.subscriptions.keys()], [ready(1)]);
	const changed = { ...other, pixels: [8] };
	await s.canvas.refresh(() => [oled, changed], true);
	assert.deepEqual(s.messages, [[topic(1), changed]]);
	assert.equal(s.opens.length, 2);
	await s.canvas.close();
	assert.deepEqual(s.closes, [b.id]);
	assert.equal(s.subscriptions.size, 0);
	assert.deepEqual(s.warnings, []);
});

for (const [cause, config] of [
	['画布拒绝标记', {}],
	['画布抛错', { accept: () => { throw Error('unsupported'); } }],
	['布局空间不足', { positions: ['x'] }],
]) {
	test(`${cause}时仅尝试一次，手动关闭所有窗口后不再读帧`, async (t) => {
		const s = setup(t, config);
		await s.canvas.refresh(() => [oled, lcd], true);
		await s.canvas.refresh(() => [{ ...oled, pixels: [1] }, lcd], true);
		assert.deepEqual(s.paints, config.positions ? [] : ['sim']);
		assert.equal(s.messages.length, 3);
		for (const w of s.opens) await w.options.buttonCallbackFn('close');
		let reads = 0;
		await s.canvas.refresh(() => { reads++; return [oled, lcd]; }, true);
		assert.equal(reads, 0);
		await s.canvas.close();
		assert.equal(s.opens.length, 2);
		assert.equal(s.subscriptions.size, 0);
		assert.deepEqual([s.warnings, s.clears, s.closes], [[], [], []]);
	});
}

for (const [cause, failed] of [['被拒绝', () => false], ['抛错', () => { throw Error('unavailable'); }]]) {
	test(`首个窗口打开${cause}时只提示一次，其余屏幕仍可更新和清理`, async (t) => {
		const s = setup(t, { tab: '', open: path => path === '/iframe/displays.html' ? failed() : true });
		const changed = { ...lcd, pixels: [2] };
		await s.canvas.refresh(() => [oled, lcd], true);
		await s.canvas.refresh(() => [{ ...oled, pixels: [1] }, changed], true);
		assert.deepEqual([...s.subscriptions.keys()], [ready(1)]);
		assert.deepEqual(s.messages, [[topic(1), lcd], [topic(1), changed]]);
		assert.equal(s.warnings.length, 1);
		assert.match(s.warnings[0], /双击/);
		assert.equal(s.opens.length, 2);
		await s.canvas.close();
		assert.deepEqual(s.closes, [s.opens[1].id]);
		assert.equal(s.subscriptions.size, 0);
	});
}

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

test('发布失败不遗留窗口，某一窗口清理失败仍继续关闭其他窗口', async (t) => {
	const s = setup(t, { tab: '' });
	const bus = globalThis.eda.sys_MessageBus;
	const publish = bus.publish;
	bus.publish = (key, data) => {
		if (key === topic(0)) throw Error('offline');
		publish(key, data);
	};
	await s.canvas.refresh(() => [oled, lcd], true);
	assert.deepEqual(s.messages, [[topic(1), lcd]]);
	assert.equal(s.warnings.length, 1);
	globalThis.eda.sys_IFrame.closeIFrame = id => {
		s.closes.push(id);
		if (id === s.opens[0].id) throw Error('disposed');
		return true;
	};
	await s.canvas.close();
	assert.deepEqual(s.closes, s.opens.map(w => w.id));
	assert.equal(s.subscriptions.size, 0);
});

test('超过已打包的 16 个独立窗时提示双击，不打开不存在的文件', async (t) => {
	const s = setup(t, { tab: '' });
	const frames = Array.from({ length: 17 }, (_, i) => ({ ...oled, uid: String(i), ref: 'U' + i }));
	await s.canvas.refresh(() => frames, true);
	assert.equal(s.opens.length, 16);
	assert.equal(s.opens[15].path, '/dist/display-15.html');
	assert.equal(s.warnings.length, 1);
	assert.match(s.warnings[0], /U16.*双击/);
	await s.canvas.close();
	assert.equal(s.closes.length, 16);
});
