import assert from 'node:assert/strict';
import test from 'node:test';
import { displayGeometry, displayLayout, screenAreas, screenPositions } from '../../src/display-layout.ts';
import { wireLabels } from '../../src/wire-labels.ts';
import { InstrumentLibrary } from '../../src/instrument-library.ts';
import { labParts, legacyDisplayParts } from '../../src/lab-parts.ts';

const compact = labParts.filter(p => p.category === '显示屏');
const [oled, lcd] = legacyDisplayParts.filter(p => p.glass);
const drawing = (parts, wires = []) => ({ parts, wires, omitted: [] });

function placed(spec, x = 200, y = 300, xx = 1, xy = 0, yx = 0, yy = -1) {
	// Deliberately give the wrong orientation and shuffled pins. The visible
	// aperture follows the actual contacts, not their enumeration order.
	return {
		uid: spec.deviceId, model: 'display', profile: spec.model, x, y, rotation: 180, mirror: false,
		pins: spec.pins.map(pin => ({
			number: pin.number, x: x + xx * pin.x - yx * pin.y, y: y + xy * pin.x - yy * pin.y,
		})).reverse(),
	};
}

test('扩展库只列紧凑模块，旧图仍可按两代 UUID 取到原脚位', async () => {
	const { device, symbol } = new InstrumentLibrary().providers('test');
	const oldIds = [
		['28b625c588654397b597e173ff10d24a', '19aa939dd0e347e4bd2ddd1ee7a69cc5'],
		['d2a5ec602e414e21b35194c7cba34d43', 'c6d84fbada624695931dd6fb18b93078'],
		['ab93f18923a6477f968cb9a4d7118a54', '72fe4ffdf57a4642841eb4079900f066'],
		['08423e55afec402996062c3c6ec0eb5a', '4ee11c9077ac4e0aa5532aff09a23a48'],
	];
	assert.equal(compact.length, 2);
	for (const [provider, key] of [[device, 'deviceId'], [symbol, 'symbolId']]) {
		const { lists } = await provider.getList({ query: { classification: ['显示屏'] } });
		assert.deepEqual(lists.map(row => row.uuid), compact.map(spec => spec[key]));
	}
	for (const [i, [deviceId, symbolId]] of oldIds.entries()) {
		const spec = compact[i % 2];
		assert.equal((await device.getDetail(spec.name)).uuid, spec.deviceId);
		assert.equal((await symbol.getDetail(spec.name)).uuid, spec.symbolId);
		assert.equal((await device.getDetail(deviceId)).symbol.uuid, symbolId);
		assert.equal(await (await symbol.getDetail(symbolId)).data.text(), legacyDisplayParts[i].source);
		assert.deepEqual(legacyDisplayParts[i].attributes(), spec.attributes());
		const x = [75, 75, 120, 100][i], y = i < 2 ? 5 : 0;
		assert.deepEqual(legacyDisplayParts[i].pins.map(p => [p.x, p.y]), [[-x, y], [-x, y - 20], [x, y], [x, y - 20]]);
	}
	for (const [i, spec] of [oled, lcd].entries()) {
		const rows = spec.source.trim().split('\n').map(row => JSON.parse(row));
		const frames = rows.filter(row => row[0] === 'RECT');
		assert.equal(frames.length, 3);
		const [, , left, top, right, bottom] = frames[2];
		assert.deepEqual([right - left, top - bottom], i === 0 ? [132, 68] : [100, 22]);
		for (const [record, , , key, , , , x] of rows) {
			if (record === 'ATTR' && key === 'NAME')
				assert.ok(Math.abs(x) >= right + 20, '引脚标签不应压住内框');
		}
		assert.equal(displayGeometry.get(spec.model).width + 4, right - left);
	}
});

test('紧凑符号在网格上保留四针与小屏图标，像素框在整个符号之外，旋转镜像均不遮挡', () => {
	for (const [i, spec] of compact.entries()) {
		const rows = spec.source.trim().split('\n').map(row => JSON.parse(row));
		assert.deepEqual(rows.find(r => r[0] === 'PART')[2].BBOX, [-50, 30, 50, -30]);
		assert.deepEqual(spec.pins.map(p => [p.name, p.x, p.y]), [['GND', -70, 0], ['VCC', -70, -20], ['SCL', 70, 0], ['SDA', 70, -20]]);
		const [, , l, t, r, b] = rows.find(row => row[0] === 'RECT' && row[9] === 'glass');
		assert.deepEqual([r - l, t - b], i === 0 ? [40, 20] : [40, 12]);
		for (const row of rows.filter(row => row[0] === 'ATTR' && row[3] === 'NAME'))
			assert.ok(Math.abs(row[7]) >= r + 20);
		for (const [xx, xy, yx, yy] of [[1, 0, 0, -1], [0, 1, 1, 0], [-1, 0, 0, -1], [0, -1, 1, 0]]) {
			const part = placed(spec, 200, 300, xx, xy, yx, yy);
			const place = displayLayout(drawing([part])).get(part.uid);
			assert.ok(place.anchor);
			const { width, height } = displayGeometry.get(spec.model);
			assert.ok(Math.abs(place.x - part.x) > (xx ? 70 : 30) + width / 2
				|| Math.abs(place.y - part.y) > (yy ? 30 : 70) + height / 2);
		}
	}
});

test('按四个实际锚点还原大屏框，旋转和镜像均不反转图纸纵轴', () => {
	for (const spec of [oled, lcd]) {
		for (const [xx, xy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
			for (const sign of [1, -1]) {
				const yx = xy * sign || 0, yy = -xx * sign || 0;
				const part = placed(spec, 120, -270, xx, xy, yx, yy);
				const result = displayLayout(drawing([part]));
				assert.deepEqual(result.get(part.uid), { x: 120 + yx * 10, y: -270 + yy * 10, xx, xy, yx, yy });
			}
		}
	}
});

test('原图标注避开 LCD 与 OLED 的实际像素区，包括旋转、镜像和分离小屏', () => {
	for (const spec of [oled, lcd, ...compact]) {
		for (const pose of [[1,0,0,-1],[0,1,1,0],[-1,0,0,-1]]) {
			const part = { ...placed(spec, 200, 300, ...pose), nets:['','GND','VCC','SCL','SDA'] };
			const board = drawing([part], [{ net:'A', line:[-100,225,500,225] }]);
			const layout = screenPositions(board);
			assert.equal(layout, screenPositions(board));
			const p = layout.get(part.uid);
			assert.ok(p);
			const { width, height } = displayGeometry.get(part.profile);
			const [area] = screenAreas(board);
			assert.ok(area.left < p.x - (p.xx ? width : height) / 2);
			assert.ok(area.top > p.y + (p.yy ? height : width) / 2);
			const sim = { board, engine:{readVoltage:()=>3.3} };
			const flows = [{net:'A',a:{x:-100,y:225},b:{x:500,y:225},ma:1}];
			const labels = JSON.parse(wireLabels(sim,flows,new Map(),{voltage:true,current:true}));
			assert.ok(labels.includes('voltage'));
			for (let i=0; i<labels.length; i+=6) {
				const x = labels[i+3], y = labels[i+4];
				assert.ok(x+46<=area.left || x-46>=area.right || y+10<=area.bottom || y-10>=area.top);
			}
		}
	}
});

test('两种手绑排座按就近空白放置，避开共享导线、器件和另一块屏，不依赖枚举顺序', () => {
	const parts = [oled, lcd].map((spec, i) => {
		const x = 440 + 120 * i;
		return { ...placed(spec, x, 200), pins: [110, 150, 250, 290].map((y, j) => ({ x, y, number: String(j + 1) })) };
	});
	const wires = [110, 150, 250, 290].map(y => ({ line: [[110, y, 440, y], [440, y, 560, y]] }));
	const board = drawing(parts, wires);
	const copy = structuredClone(board);
	const layout = displayLayout(board);
	assert.deepEqual(board, copy);
	assert.equal(layout.size, 2);
	assert.deepEqual(layout, displayLayout(drawing([...parts].reverse(), wires)));
	const [a, b] = parts.map(part => layout.get(part.uid));
	assert.ok(Math.abs(a.x - b.x) > 116 || Math.abs(a.y - b.y) > 45);
	for (const [i, p] of [a, b].entries()) {
		assert.equal(p.anchor.x, parts[i].x);
		const { width, height } = displayGeometry.get(parts[i].profile);
		for (const { line } of wires)
			assert.ok(Math.abs(p.y - line[0][1]) > height / 2 + 2 || p.x - width / 2 - 2 > 560);
	}
	board.omitted.push({ x: a.x, y: a.y, pins: [] });
	assert.notDeepEqual(displayLayout(board).get(parts[0].uid), a);
});

test('旧无框模块在旁边绘制，靠近原端子，不覆盖实线和大屏符号', () => {
	const old = placed(legacyDisplayParts[0], 220, 300, 0, 1, 1, 0);
	const fresh = placed(lcd, 400, 300);
	const points = displayLayout(drawing([old, fresh], [{ line: [100, 180, 100, 400] }]));
	assert.equal(points.size, 2);
	const a = points.get(old.uid);
	assert.ok(a.anchor);
	assert.ok(Math.abs(a.x - 220) > 35 + 64 || Math.abs(a.y - 300) > 75 + 32);
	assert.ok(Math.abs(a.x - 100) > 66);
	assert.ok(Math.abs(a.x - 400) > 100 + 64 || Math.abs(a.y - 300) > 30 + 32);
	assert.equal(points.get(fresh.uid).anchor, undefined);
});

test('缺失或重叠的端子、遮挡内框及附近满布线路时不猜位置', () => {
	const part = placed(oled);
	assert.equal(displayLayout(drawing([{ ...part, pins: part.pins.slice(1) }])).size, 0);
	assert.equal(displayLayout(drawing([{ ...part, pins: part.pins.map(p => ({ ...p, x: 0, y: 0 })) }])).size, 0);
	assert.equal(displayLayout(drawing([{ ...part, model: 'sensor' }])).size, 0);
	assert.equal(displayLayout(drawing([part], [{ line: [0, 300, 450, 300] }])).size, 0);
	const wires = Array.from({ length: 80 }, (_, i) => ({ line: [-1000, i * 10, 1000, i * 10] }));
	assert.equal(displayLayout(drawing([placed(legacyDisplayParts[0])], wires)).size, 0);
});
