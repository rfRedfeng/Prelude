import assert from 'node:assert/strict';
import test from 'node:test';
import { originalParts } from '../../src/board.ts';
import { plan } from '../../src/devices.ts';
import { instrumentProperties, lab, logic, scope } from '../../src/instrument-library.ts';
import { labParts } from '../../src/lab-parts.ts';
import { instruments } from '../../src/meters.ts';
import { canonicalWire, NativePage, openLabPage } from '../../src/native.ts';
import { body } from '../../src/registry.ts';
import { isScope, readScope } from '../../src/scope-device.ts';
import { mqttThermal } from './mqtt-fixture.mjs';

const wrap = row => Object.fromEntries(Object.keys(row).map(k => [`getState_${k}`, () => row[k]]));
function meter(spec, ref, x, y) {
	return {
		PrimitiveId: ref,
		Designator: ref,
		ComponentType: 'part',
		OtherProperty: instrumentProperties(spec, 'system'),
		pins: spec.pins.map((pin, i) => ({ PinName: pin.name, PinNumber: String(i + 1), X: x + pin.x, Y: y + pin.y })),
	};
}

test('示波器可独立搜索，目录、预览、五个无源端子和 ERC 属性保持一致', async () => {
	const { device, symbol } = lab.providers('system');
	const query = { classification: ['仪器仪表'], wd: '示波器' };
	assert.equal((await device.getList({ query })).count, 1);
	assert.equal((await symbol.getList({ query })).lists[0].uuid, scope.symbolId);
	const entry = await device.getDetail(scope.deviceId);
	assert.equal(entry.attributes.Designator, 'SC1');
	assert.equal(entry.attributes.Value, scope.name);
	assert.equal(entry.value, scope.name);
	assert.equal(entry.attributes['Cosim Instrument'], scope.model);
	assert.equal(entry.attributes['Sim Model'], body('probe').uuid);
	assert.notEqual(entry.symbol.uuid, logic.symbolId);
	const data = await entry.symbol.data.text();
	assert.match(data, /SCOPE/);
	const rows = data.trim().split('\n').map(row => JSON.parse(row));
	const anchors = rows.filter(r => r[0] === 'PIN').map(([_, id, ,, x, y]) => {
		const attrs = Object.fromEntries(rows.filter(r => r[0] === 'ATTR' && r[2] === id).map(r => [r[3], r[4]]));
		assert.equal(attrs['Pin Type'], 'Passive');
		return [attrs.NUMBER, attrs.NAME, x, y];
	});
	assert.deepEqual(anchors, [['1', 'GND', -70, -35], ['2', 'CH1', -70, 30], ['3', 'CH2', -70, 15], ['4', 'CH3', -70, 0], ['5', 'CH4', -70, -15]]);
});

test('示波器严格按身份、实际脚号及坐标识别，允许多台但拒绝同名探针、异常端子和重复位号', async (t) => {
	const before = globalThis.eda;
	t.after(() => {
		globalThis.eda = before;
	});
	const a = meter(scope, 'SC9', 100, 200);
	const b = meter(scope, 'SC1', 200, 200);
	globalThis.eda = { sch_PrimitiveComponent: { getAllPinsByPrimitiveId: id => (id === 'SC9' ? a : b).pins.map(wrap).reverse() } };
	assert.equal(isScope(wrap(meter(logic, 'LA1', 0, 0))), false);
	const part = wrap(a);
	assert.equal(isScope(part), true);
	assert.deepEqual((await readScope(part)).pins.map(p => p.channel), ['GND', 'D0', 'D1', 'D2', 'D3']);
	const pair = await instruments([part, wrap(b)], new Set());
	assert.deepEqual(pair.devices.map(d => d.body.ref), ['SC9', 'SC1']);
	await assert.rejects(instruments([part, wrap({ ...b, Designator: 'SC9' })], new Set()), /身份冲突/);
	a.Designator = 'OSC1';
	await assert.rejects(readScope(part), /身份/);
	a.Designator = 'SC9';
	a.OtherProperty['Sim Model'] = body('oscilloscope').uuid;
	await assert.rejects(readScope(part), /模型/);
	a.OtherProperty = instrumentProperties(scope, 'system');
	a.pins[1].PinName = 'D0';
	await assert.rejects(readScope(part), /CH1/);
	a.pins[1].PinName = 'CH1';
	a.pins[1].Y = a.pins[2].Y;
	await assert.rejects(readScope(part), /重叠/);
});

// Use the same real C3 fixture through both the mapped drawing and the
// direct-page reader. No runtime waveforms or recorded voltages are injected.
function drawing(t, direct) {
	const before = globalThis.eda;
	t.after(() => {
		globalThis.eda = before;
	});
	const board = mqttThermal();
	const design = plan(board);
	const parts = [];
	const map = { project: 'demo', frame: 'sheet', bodies: [], wires: [] };
	function put(id, ref, props, pins, device, symbol) {
		parts.push({
			PrimitiveId: id,
			ComponentType: 'part',
			Designator: ref,
			Component: { uuid: device },
			Symbol: { uuid: symbol },
			OtherProperty: direct ? props : { ...props, CosimUID: id },
			X: 0,
			Y: 0,
			Rotation: 0,
			Mirror: false,
			pins: pins.map(([PinNumber, PinName, X, Y]) => ({ PinNumber, PinName, X, Y })),
		});
		if (id === board.mcu.uid)
			map.mcu = id;
		else map.bodies.push({ uid: id, body: id });
	}
	for (const part of originalParts(board)) {
		const spec = labParts.find(s => s.deviceId === part.props.Device);
		const pins = part.pins.map(({ number, x, y }) => [number, spec.pins.find(p => p.number === number).name, x, y]);
		put(part.uid, part.ref, spec.attributes('system'), pins, spec.deviceId, spec.symbolId);
	}
	const models = {
		R: ['Resistor', '8be60972bfca48309599b114ee1ccaf4'],
		LED: ['LED', '44bd69847a634b36a1289e6297577e87'],
		V: ['Rail', 'e361280e076044b7ac25ead4da468c6c'],
		G: ['Ground', body('meterGround').uuid],
	};
	for (const d of design.devices) {
		const [name, uuid] = models[d.model];
		put(d.uid, d.ref, { 'Value': d.value ?? name, 'Sim Model Title': name, 'Sim Model': uuid, 'Voltage[V]': d.value }, d.anchors.map(([x, y], i) => [String(i + 1), '', x, y]));
	}
	const wires = design.wires.map(({ line, net }, i) => ({ PrimitiveId: `w${i}`, Net: net, Line: line.flat() }));
	map.wires = wires.map(w => w.PrimitiveId);
	map.wireState = JSON.stringify(design.wires.map((w, i) => [map.wires[i], canonicalWire(w)]).sort());
	const sc = meter(scope, 'SC1', 710, 285);
	const la = meter(logic, 'LA3', 920, 285);
	parts.push(sc, la);
	for (const [ref, X] of [['GND50', 640], ['GND51', 850]]) {
		parts.push({
			PrimitiveId: ref,
			Designator: ref,
			ComponentType: 'part',
			OtherProperty: { 'Sim Model Title': 'Ground', 'Sim Model': body('meterGround').uuid },
			pins: [{ PinNumber: '1', PinName: '1', X, Y: 250 }],
		});
	}
	const path = net => wires.find(w => w.Net === net).Line;
	for (const [net, x, y, padX, padY] of [['LED_OUT', 515, 350, 640, 315], ['SCL', 520, 450, 640, 300], ['LED_A', 625, 350, 640, 285], ['SDA', 660, 490, 850, 315]]) {
		path(net).push(x, y, x, padY, x, padY, padX, padY);
	}
	const sheet = wrap({ PrimitiveId: 'sheet', ComponentType: 'sheet' });
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: map.project }) },
		dmt_SelectControl: { getCurrentDocumentInfo: () => undefined },
		dmt_EditorControl: { getSplitScreenTree: () => ({ tabs: [{ documentType: 9, tabId: 'sim@demo' }] }) },
		sch_PrimitiveComponent: {
			getAllPrimitiveId: () => [map.frame],
			getAll: kind => kind ? parts.map(wrap) : [sheet, ...parts.map(wrap)],
			getAllPinsByPrimitiveId: id => parts.find(p => p.PrimitiveId === id).pins.map(wrap),
		},
		sch_PrimitiveAttribute: { getAll: () => [] },
		sch_PrimitiveWire: {
			getAll: () => wires.map(wrap),
			get: ids => wires.filter(w => ids.includes(w.PrimitiveId)).map(wrap),
		},
	};
	return { sc, path, wires, parts, view: direct ? openLabPage() : new NativePage(map, board, design) };
}

for (const direct of [true, false]) {
	test(`${direct ? '独立页' : '配对页'}同时读取 SC1 和 LA3，独立接地、调整信号、删除仪器后重新读图`, async (t) => {
		const d = drawing(t, direct);
		const page = await d.view;
		await page.rebuild();
		const { board } = page;
		const osc = () => page.instrument('@scope:SC1');
		const analyzer = () => page.instrument('@analyzer:LA3');
		const scopeClips = osc().clips;
		const clips = analyzer().clips;
		const net = board.leds[0].nets[2];
		assert.equal(osc().body.ref, 'SC1');
		assert.equal(analyzer().body.ref, 'LA3');
		assert.deepEqual(scopeClips.map(c => [c.channel, c.net]), [['GND', 'GND'], ['D0', board.gpio.get(7)], ['D1', board.gpio.get(6)], ['D2', net]]);
		assert.deepEqual(clips.map(c => [c.channel, c.net]), [['GND', 'GND'], ['D0', board.gpio.get(5)]]);
		assert.deepEqual(page.measured, []);
		assert.equal((await page.preflight()).scope, 'SC1');
		if (direct) {
			d.parts.find(p => p.Designator === 'GND50').pins[0].Y = 240;
			d.wires.push({ PrimitiveId: 'return', Net: '', Line: [640, 250, 640, 240] });
			await page.rebuild();
			assert.equal(osc().clips[0].net, 'GND');
		}
		d.path('LED_A').splice(-8);
		await page.rebuild();
		assert.deepEqual(osc().clips.map(c => c.channel), ['GND', 'D0', 'D1']);
		assert.deepEqual(analyzer().clips, clips);
		d.path('LED_OUT').splice(-8);
		d.path('SCL').splice(-8);
		if (direct)
			d.wires.pop();
		d.parts.splice(d.parts.indexOf(d.sc), 1);
		d.parts.splice(d.parts.findIndex(p => p.Designator === 'GND50'), 1);
		await page.rebuild();
		assert.equal(osc(), undefined);
		assert.equal(page.uniqueRef('scope'), undefined);
		assert.deepEqual(analyzer().clips, clips);
	});
}
