import assert from 'node:assert/strict';
import test from 'node:test';
import { instrumentProperties, lab, logic, scope } from '../../src/instrument-library.ts';
import { instruments } from '../../src/meters.ts';
import { body } from '../../src/registry.ts';
import { isScope, readScope } from '../../src/scope-device.ts';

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
	assert.equal(entry.attributes['Prelude Instrument'], scope.model);
	assert.equal(entry.attributes['Sim Model'], undefined);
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
