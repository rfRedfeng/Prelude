import assert from 'node:assert/strict';
import test from 'node:test';
import { SheetDisplays } from '../../src/sheet-displays.ts';
import { displayReadings } from '../../src/readings.ts';

const oled = { uid: 'x', ref: 'OLED1', kind: 'oled', width: 8, height: 1, pixels: [0xAC], on: true, writes: 100 };
const lcd = { ...oled, uid: 'y', ref: 'LCD1', kind: 'lcd', backlight: true };
const placement = { x: 45, y: 0, xx: 1, xy: 0, yx: 0, yy: -1 };

for (const [cause, tab, accept] of [
	['无目标页签', '', false],
	['画布拒绝标记', 'sim', false],
	['正常绘制', 'sim', true],
]) {
	test(cause + '时不弹屏，双击面板仍按器件读取最新帧', async (t) => {
		const original = globalThis.eda;
		t.after(() => { globalThis.eda = original; });
		const calls = [], warnings = [], markers = [];
		globalThis.eda = {
			sys_IFrame: { openIFrame: (...args) => calls.push(args), closeIFrame: (...args) => calls.push(args) },
			sys_MessageBus: { publish: (...args) => calls.push(args), subscribe: (...args) => calls.push(args) },
		};
		const frames = [oled, lcd];
		const displays = new Map(frames.map((frame, i) => [frame.uid, () => frames[i]]));
		const sim = { engine: { peripherals: { displays } } };
		const canvas = new SheetDisplays(tab, {
			generateIndicatorMarkers: (...params) => { markers.push(params.at(-1)); return accept; },
			removeIndicatorMarkers: target => { markers.push('clear ' + target); return true; },
		}, new Map(frames.map(frame => [frame.uid, placement])), message => warnings.push(message));
		assert.deepEqual(displayReadings(sim, new Set()), []);
		await canvas.refresh(() => displayReadings(sim), true);
		for (const [i, frame] of frames.entries()) {
			const selected = new Set([frame.uid]);
			assert.deepEqual(displayReadings(sim, selected), [frame]);
			frames[i] = { ...frame, pixels: [i + 1], writes: 200 };
			await canvas.refresh(() => displayReadings(sim), true);
			assert.deepEqual(displayReadings(sim, selected), [frames[i]]);
		}
		await canvas.close();
		assert.deepEqual(calls, []);
		assert.deepEqual(warnings, []);
		assert.deepEqual(markers, accept ? ['sim', 'clear sim', 'sim', 'clear sim', 'sim', 'clear sim'] : tab ? ['sim'] : []);
	});
}

test('真实绘图异常仅提示一次，保留双击入口', async () => {
	const warnings = [];
	const canvas = new SheetDisplays('sim', {
		generateIndicatorMarkers() { throw Error('SDK error'); },
		removeIndicatorMarkers: () => true,
	}, new Map([[oled.uid, placement]]), message => warnings.push(message));
	await canvas.refresh(() => [oled], true);
	await canvas.refresh(() => [oled], true);
	await canvas.close();
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /SDK error.*双击/);
});
