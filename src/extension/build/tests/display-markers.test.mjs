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

test('电流按时间积分，不让总线额外采样扭曲 PWM，长时间无变化后清空旧读数', async () => {
	const { ChargeWindow } = await import('../../src/wire-flow.ts');
	const window = new ChargeWindow(1);
	for (const duty of [0.1,0.5,0.9]) {
		const start = duty === 0.1 ? 0 : duty === 0.5 ? 20000 : 40000;
		for (const at of [start, start + 10000]) {
			window.advance(at);
			window.sample[0] = 5;
			for (let i = 0; i < 200; i++) window.advance(at + i);
			window.advance(at + 10000 * duty);
			window.sample[0] = 0;
		}
		window.advance(start + 20000);
		assert.equal(window.mean(0),5 * duty);
	}
	window.advance(1000000);
	assert.equal(window.mean(0),0);
});

test('暂停切换只重启变化通道的积分，跨越半个采样桶后按实际导通时间计量', async () => {
	const { ChargeWindow } = await import('../../src/wire-flow.ts');
	const window = new ChargeWindow(2);
	window.sample.set([3, 8]);
	window.advance(20000);
	window.sample[1] = 0;
	window.advance(20750);
	const before = window.sample.slice();
	window.sample[0] = -4;
	window.restartChanged(before);
	assert.equal(window.mean(0), -4);
	assert.equal(window.mean(1), 8);
	window.advance(21000);
	assert.equal(window.mean(0), -4);
	assert.equal(window.mean(1), 7.6);
	window.sample[0] = 0;
	window.advance(21750);
	assert.equal(window.mean(0), -1);
	window.advance(40999);
	assert.equal(window.mean(0), -1000 / 20249);
	window.advance(41000);
	assert.equal(window.mean(0), 0);
});

test('分叉只在真实节点分流，交叉、断线、重复走线与探头不能凭空产生电流', async () => {
	const { WireFlow, ChargeWindow } = await import('../../src/wire-flow.ts');
	const term = (x, y, net) => ({ uid: x + ',' + y, nets: ['',net], pins: [{ x,y,number:'1' }] });
	const parts = [term(0,0,'n'),term(60,0,'n'),term(30,30,'n'),term(50,-20,'k'),term(50,20,'k')];
	const wires = [[0,0,60,0],[30,0,30,30],[30,0,30,-10],[50,-20,50,20],[0,0,30,0]].map(line => ({ line,net:'' }));
	const graph = new WireFlow({ parts,wires });
	const charge = new ChargeWindow(graph.size);
	for (const [i,ma] of [5,-2,-3,4,-4].entries()) charge.sample[graph.pins.get(parts[i].uid).get(1)] = ma;
	const flows = graph.read(charge,new Set());
	assert.deepEqual(flows.map(f => Math.abs(f.ma)).sort(),[2,3,4,5]);
	assert.equal(flows.filter(f => f.net === 'k').length,1);
	assert.ok(flows.every(f => f.net === 'k' || f.a.y >= 0 && f.b.y >= 0));
	charge.sample[graph.pins.get('0,0').get(1)] = 0;
	assert.ok(graph.read(charge,new Set()).every(f => f.net === 'k'));
	const ring = new WireFlow({ parts: parts.slice(0,2),wires: [[0,0,60,0],[0,0,30,30],[30,30,60,0]].map(line => ({ line,net:'n' })) });
	assert.deepEqual(ring.read(new ChargeWindow(ring.size),new Set(['n'])),[]);
});

test('电流颜色、方向和速度随实测电流变化，暂停冻结，标记均在物理线路内', async () => {
	const { CurrentMarkers } = await import('../../src/current-markers.ts');
	let cycle = 0;
	const line = { a:{ x:0,y:15 }, b:{ x:60,y:15 }, offset:8,id:0,net:'io' };
	function animation(ma, alarm = false) {
		const painter = new CurrentMarkers();
		const sim = { cpu: { cycles: () => cycle }, visuals: { flows: () => [{ ...line,ma,alarm }] } };
		return time => painter.read({},sim,time).groups;
	}
	const slow = animation(0.1), fast = animation(5), reverse = animation(-5);
	const first = result => [...result.values()][0][0].startX;
	const x = first(slow(0));
	assert.equal(first(fast(0)), x);
	assert.equal(first(reverse(0)), x);
	cycle++;
	const moving = fast(100);
	assert.ok(first(moving) > first(slow(100)));
	assert.ok(first(reverse(100)) < x);
	assert.deepEqual(fast(200), moving);
	assert.notEqual([...moving.keys()][0], [...slow(100).keys()][0]);
	assert.ok([...moving.values()].flat().every(m => m.startY === 15 && m.endY === 15 && m.startX >= 0 && m.endX <= 60));
	assert.equal(animation(0,true)(0).get('#ff4141').length,3);
});

test('多色线路和器件在同一个标签页画出，部分失败会清除已画的批次', async () => {
	const { canvas, events } = sheet();
	const groups = new Map([['#00ff00',[{ type:'point',x:1,y:1 }]],['#ff4141',[{ type:'point',x:2,y:2 }]]]);
	await canvas.refresh(() => [frame], true, undefined,1,() => ({ marks:[],key:'v1',groups }));
	assert.equal(events.length,3);
	assert.ok(events.every(e => e.target === 'target'));
	await canvas.close();
	assert.deepEqual(events.at(-1),{ clear:'target' });
	let n = 0;
	const missing = sheet({}, 'target', new Map());
	await missing.canvas.refresh(() => [frame], true, undefined, 1, () => ({ marks: [], key: 'v2', groups }));
	assert.equal(missing.events.length, 2);
	const other = sheet({ generateIndicatorMarkers: () => ++n === 1 });
	await other.canvas.refresh(() => [], true, undefined,1,() => ({ marks:[],key:'v1',groups }));
	assert.deepEqual(other.events,[{ clear:'target' }]);
});

test('普通图 LED 在引脚中点发光，平均电流调节颜色及面积，零电流不留光', () => {
	const board = { leds: [{ uid:'D', x:10, y:20, pins:[{x:5,y:20},{x:25,y:20}] }], switches:[] };
	function light(ma) {
		const groups = new Map();
		componentMarkers(board, { visuals: { led: () => ma } }, { groups });
		return [...groups.entries()];
	}
	const [[low,a]] = light(0.5);
	const [[high,b]] = light(5);
	assert.ok(parseInt(high.slice(3,5),16) > parseInt(low.slice(3,5),16));
	assert.ok(b.length > a.length && b.some(m => m.type === 'circle' && m.x === 15 && m.y === 20));
	assert.deepEqual(light(0), []);
});

test('供电告警随状态恢复，过流锁断时不再绘制接通标记', () => {
	const board = { leds: [], switches: [], parts: [
		{ uid: 'J1', model: 'INLET', x: 10, y: 10, power: {} },
		{ uid: 'VR1', model: 'LDO', profile: 'ams.ams1117-33', x: 50, y: 100 },
	] };
	const rows = [{ uid: 'J1', status: '过流保护' }, { uid: 'VR1', status: '稳压', temperatureC: 115 }];
	const sim = { closed: new Set(['J1']), engine: { measurements: () => rows } };
	const groups = new Map();
	const fault = componentMarkers(board, sim, { groups });
	assert.equal(groups.get('#ff4141').length, 3);
	assert.equal(groups.get('#ffae36').length, 1);
	assert.equal(fault.marks.length, 0);
	rows[0].status = '正常';
	rows[1].temperatureC = 50;
	groups.clear();
	const live = componentMarkers(board, sim, { groups });
	assert.equal(groups.size, 0);
	assert.equal(live.marks.length, 1);
	assert.notEqual(live.key, fault.key);
});
