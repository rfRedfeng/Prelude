import assert from 'node:assert/strict';
import test from 'node:test';
import { readAnalyzer, restoreAnalyzerValue } from '../../src/analyzer-device.ts';
import { defaults } from '../../src/circuit.ts';
import { InstrumentLibrary, instrumentProperties, lab, logic } from '../../src/instrument-library.ts';
import { instrumentWires, matchesMeterLeads } from '../../src/instrument-wires.ts';
import { Network } from '../../src/signals/network.ts';
import { restoreSimulationSymbols } from '../../src/simulation-symbol.ts';
import { checkValues, copyValue, EmptyValues } from '../../src/simulation-values.ts';

test('ERC 预检区分无属性和空值，创建仿真副本只回填有依据的值', () => {
	const part = { props: { 'Value': '100nF', 'Manufacturer Part': 'C-X', 'Supplier Part': 'C100' } };
	const attrs = { Value: '', custom: 7 };
	assert.deepEqual(copyValue(attrs, part), { Value: '100nF', custom: 7 });
	assert.equal(attrs.Value, '');
	assert.equal(copyValue({ Value: '手填' }, part).Value, '手填');
	assert.equal(copyValue({ Value: 0 }, part).Value, 0);
	assert.deepEqual(copyValue({}, part), {});
	delete part.props.Value;
	assert.equal(copyValue(attrs, part, '备选').Value, 'C-X');
	assert.equal(copyValue(attrs, undefined, 'PRX').Value, 'PRX');
	const component = (id, props) => ({
		getState_Designator: () => id,
		getState_PrimitiveId: () => 'without-ref',
		getState_OtherProperty: () => props,
	});
	checkValues([component('GND1', {}), component('R1', { Value: 0 })]);
	assert.throws(() => checkValues([component('LA9', copyValue(attrs)), component('R2', { Value: '  ' }), component('', { Value: null })]), (error) => {
		assert.ok(error instanceof EmptyValues);
		assert.deepEqual(error.refs, ['LA9', 'R2', 'without-ref']);
		return true;
	});
});

test('插件自带独立符号和器件，搜索、预览、按 ID 获取都来自同一份端子定义', async () => {
	const { symbol, device } = lab.providers();
	const list = await device.getList({ query: { wd: '逻辑分析仪' } });
	assert.equal(list.count, 1);
	assert.equal((await symbol.getList({ query: { wd: 'LA4' }, page: 2, pageSize: 1 })).lists.length, 0);
	assert.ok((await device.getList({ query: { wd: 'SENSOR' } })).count >= 5);
	assert.equal((await device.getList({ query: { wd: 'missing-device-unknown' } })).count, 0);
	const entry = await device.getDetail(list.lists[0].uuid);
	const item = await symbol.getDetail(entry.symbol.uuid);
	assert.equal(item.name, entry.name);
	assert.equal(entry.attributes['Cosim Instrument'], logic.model);
	assert.equal(entry.attributes.Value, logic.name);
	assert.equal(await symbol.getDetail('unknown'), undefined);
	assert.equal(await item.data.text(), await entry.symbol.data.text());
	const rows = (await item.data.text()).trim().split('\n').map(row => JSON.parse(row));
	assert.equal(rows[0][1], 'SYMBOL');
	const pins = rows.filter(r => r[0] === 'PIN');
	assert.equal(pins.length, 5);
	for (const [i, pin] of pins.entries()) {
		const attributes = Object.fromEntries(rows.filter(r => r[0] === 'ATTR' && r[2] === pin[1]).map(r => [r[3], r[4]]));
		assert.equal(attributes.NUMBER, String(i + 1));
		assert.equal(attributes.NAME, ['GND', 'D0', 'D1', 'D2', 'D3'][i]);
		assert.equal(attributes['Pin Type'], 'Passive');
		assert.deepEqual(pin.slice(4, 6), [logic.pins[i].x, logic.pins[i].y]);
	}
});

test('仪器库拒绝标识冲突及重叠的端子', () => {
	const store = new InstrumentLibrary();
	assert.throws(() => store.register({ ...logic, name: ' ' }), /端子/);
	assert.equal(instrumentProperties({ ...logic, simulation: () => ({ Value: '' }) }, 'system').Value, logic.name);
	assert.throws(() => store.register({ ...logic, pins: [logic.pins[0], logic.pins[0]] }), /端子/);
	store.register(logic);
	assert.throws(() => store.register({ ...logic, name: 'LA-test', model: 'LA-test' }), /重复/);
});

test('启动和菜单在不同上下文中共用同一次扩展库注册，目录放置可直接识别', async (t) => {
	const startup = await import('../../src/instrument-library.ts?startup');
	const menu = await import('../../src/instrument-library.ts?menu');
	const saved = globalThis.eda;
	t.after(() => {
		globalThis.eda = saved;
	});
	const services = new Map();
	const registrations = [];
	globalThis.eda = {
		sys_MessageBus: {
			rpcService: (name, fn) => services.set(name, fn),
			rpcCall: async name => services.get(name)(),
		},
		lib_LibrariesList: {
			getSystemLibraryUuid: async () => 'system',
			registerExtendLibrary: async (name, providers) => {
				registrations.push({ name, providers });
				return 'live-library';
			},
		},
		sch_PrimitiveComponent: {
			getAllPinsByPrimitiveId: async () => logic.pins.map((pin, i) => ({
				getState_PinName: () => pin.name,
				getState_PinNumber: () => String(i + 1),
				getState_X: () => pin.x,
				getState_Y: () => pin.y,
			})),
		},
	};
	await startup.activateInstrumentLibrary('onCommand');
	assert.equal(services.size, 0);
	const ids = await Promise.all([startup.activateInstrumentLibrary('onStartupFinished'), startup.activateInstrumentLibrary('onStartupFinished'), menu.lab.install()]);
	assert.deepEqual(ids, ['live-library', 'live-library', 'live-library']);
	assert.equal(registrations.length, 1);
	const [{ name, providers: { symbol, device } }] = registrations;
	assert.equal(name, 'Prelude');
	for (const provider of [symbol, device]) {
		const categories = (await provider.getClassificationTree()).map(c => c.name);
		for (const name of ['仪器仪表', '主控 · 完整封装', '主控 · ESP 虚拟转接', '传感器', '通信', '存储器', '显示屏'])
			assert.ok(categories.includes(name), name);
		assert.equal((await provider.getList({ query: { classification: ['其他'] } })).count, 0);
		const list = await provider.getList({ query: { classification: ['仪器仪表'], wd: 'LA1' } });
		assert.equal(list.count, 1);
		assert.deepEqual(list.lists[0].classification, ['仪器仪表']);
	}
	const item = await device.getDetail(logic.deviceId);
	assert.equal(item.attributes.Designator, 'LA1');
	assert.equal(item.attributes.Value, logic.name);
	assert.equal(item.value, item.attributes.Value);
	for (const name of ['ESP32-C3', 'SHT31', 'BH1750', 'BMP280', 'DHT11', 'L3GD20', 'W25Q32JV', 'UART-MQTT', 'UART-COM', 'OLED 128×64', 'LCD1602']) {
		const part = await device.getDetail(name);
		assert.equal(part.value, name);
		assert.equal(part.attributes.Value, part.value);
	}
	assert.equal(item.attributes['Sim Model Path'], 'system');
	assert.equal(JSON.parse(item.attributes['SimulIDE Params']).sourceUuid, item.attributes['Sim Model']);
	const meter = await readAnalyzer({
		getState_PrimitiveId: () => 'instrument',
		getState_Designator: () => 'LA9',
		getState_OtherProperty: () => item.attributes,
	});
	assert.equal(meter.ref, 'LA9');
	assert.deepEqual(meter.pins.map(p => p.channel), ['GND', 'D0', 'D1', 'D2', 'D3']);
	const legacy = { ...item.attributes, Value: '', user: 'preserve' };
	const p = {
		getState_PrimitiveId: () => 'instrument',
		getState_Designator: () => 'LA9',
		getState_OtherProperty: () => ({ ...legacy }),
	};
	let writes = 0;
	globalThis.eda.sch_PrimitiveComponent.get = async id => id === 'instrument' && p;
	globalThis.eda.sch_PrimitiveComponent.modify = async (id, delta) => {
		assert.equal(id, 'instrument');
		assert.deepEqual(delta, { otherProperty: { ...legacy, Value: logic.name } });
		writes++;
		Object.assign(legacy, delta.otherProperty);
		return p;
	};
	await assert.rejects(restoreAnalyzerValue([p], async () => {
		throw new Error('图页已切换');
	}), /图页/);
	assert.equal(writes, 0);
	await restoreAnalyzerValue([p], async () => {});
	assert.deepEqual(legacy, { ...item.attributes, user: 'preserve' });
	await restoreAnalyzerValue([p], async () => {});
	legacy.Value = '手工型号';
	await restoreAnalyzerValue([p], async () => {});
	assert.equal(writes, 1);
});

test('同一目录列出后续注册的仪器，新条目不会继承逻辑分析仪的模型', async () => {
	const store = new InstrumentLibrary();
	store.register(logic);
	const { device } = store.providers('system');
	const spec = store.register({
		...logic,
		prefix: 'X',
		name: 'Example',
		title: '测试仪器',
		model: 'test-instrument',
		simulation: undefined,
		deviceId: 'b'.repeat(32),
		symbolId: 'c'.repeat(32),
	});
	const list = await device.getList({ query: { classification: ['仪器仪表'] } });
	assert.deepEqual(list.lists.map(entry => entry.value).sort(), [logic.name, spec.name, '信号发生器'].sort());
	const item = await device.getDetail(spec.deviceId);
	assert.equal(item.attributes['Cosim Instrument'], spec.model);
	assert.equal(item.attributes['Sim Model'], undefined);
});

test('仪器端子分工与发生器输出阻抗，禁止缺少参考端和零阻抗输出', () => {
	assert.deepEqual(logic.pins.map(p => p.role), ['reference', 'input', 'input', 'input', 'input']);
	const out = { name: 'OUT', x: 70, y: 0, role: 'output', ohms: 50 };
	const register = pins => new InstrumentLibrary().register({ ...logic, pins });
	assert.throws(() => register([out, logic.pins[1]]), /端子/);
	for (const ohms of [0, -1, Number.NaN, Infinity])
		assert.throws(() => register([logic.pins[0], { ...out, ohms }]), /端子/);
	const { pins } = register([logic.pins[0], out]);
	// Equivalent circuit only. A 50 Ω load must halve an unloaded 3.3 V pulse.
	const load = { uid: 'load', nets: ['', 'node', 'GND'], ohms: 50 };
	const net = new Network({ parts: [load], resistors: [load], sensors: [], switches: [], leds: [] }, defaults());
	const drive = { a: 'node', b: 'GND', r: pins[1].ohms, drop: 3.3 };
	net.drive([drive], new Set(), 0);
	assert.ok(Math.abs(net.v.get('node') - 1.65) < 1e-8);
	net.drive([], new Set(), 10);
	assert.equal(net.v.get('node'), 0);
});

test('只在验证过的仪器地接受零长度接触，不接受额外导线或探头以外的改线', async (t) => {
	const original = { net: 'data', line: [[0, 0, 20, 0]] };
	const tips = ['10,10'];
	const branch = { ...original, line: [[0, 0, 10, 0], [10, 0, 20, 0], [10, 0, 10, 10]] };
	assert.ok(matchesMeterLeads(original, branch, tips));
	assert.equal(matchesMeterLeads(original, { ...branch, net: 'data2' }, tips), false);
	assert.equal(matchesMeterLeads(original, { ...branch, line: branch.line.slice(1) }, tips), false);
	const item = (id, net, line) => ({ getState_PrimitiveId: () => id, getState_Net: () => net, getState_Line: () => line });
	const wire = item('w', original.net, original.line);
	const ground = item('g', '', [[5, 5, 5, 5]]);
	const saved = globalThis.eda;
	t.after(() => {
		globalThis.eda = saved;
	});
	globalThis.eda = { sch_PrimitiveWire: { get: () => [wire], getAll: () => [wire, ground] } };
	const read = points => instrumentWires(['w'], [original], tips, new Set(points));
	assert.deepEqual(await read(['5,5']), [wire]);
	await assert.rejects(read([]), /导线集合/);
	globalThis.eda.sch_PrimitiveWire.getAll = () => [wire, item('g', '', [[5, 5, 6, 5]])];
	await assert.rejects(read(['5,5']), /导线集合/);
});

test('旧仿真副本只恢复受管双重网纹，重复调用不写图，切页后不处理', async (t) => {
	const state = { addIntoBom: false, addIntoPcb: false };
	const part = {
		getState_PrimitiveId: () => 'test',
		getState_OtherProperty: () => ({ CosimUID: 'device' }),
		getState_AddIntoBom: () => state.addIntoBom,
		getState_AddIntoPcb: () => state.addIntoPcb,
	};
	let writes = 0;
	const saved = globalThis.eda;
	t.after(() => {
		globalThis.eda = saved;
	});
	globalThis.eda = { sch_PrimitiveComponent: {
		get: () => part,
		modify: (id, patch) => {
			assert.equal(id, 'test');
			assert.deepEqual(patch, { addIntoBom: true, addIntoPcb: true });
			writes++;
			Object.assign(state, patch);
			return part;
		},
	} };
	await assert.rejects(restoreSimulationSymbols([part], async () => {
		throw new Error('切页');
	}), /切页/);
	await restoreSimulationSymbols([{ ...part, getState_OtherProperty: () => ({}) }, { ...part, getState_AddIntoBom: () => true }], async () => {});
	assert.equal(writes, 0);
	for (let i = 0; i < 2; i++) await restoreSimulationSymbols([part], async () => {});
	assert.equal(writes, 1);
});
