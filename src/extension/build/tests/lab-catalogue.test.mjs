import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';

// Use the same processor switches as the standalone package in an isolated
// environment. All pins are read from the actual library symbol text.
const compiled = await build({
	stdin: {
		resolveDir: fileURLToPath(new URL('../../src/', import.meta.url)),
		contents: `
			export { labParts, legacyDisplayParts, hasLabController } from './lab-parts.ts';
			export { buildSourceSimulation } from './source-simulation.ts';
			export { lab, logic, scope } from './instrument-library.ts';
			export { legacyEnvironment } from '../../kernel/sdk.ts';
		`,
	},
	define: { COSIM_F429: 'true', COSIM_PIN_ENGINES: 'true', COSIM_DEBUG: 'true' },
	format: 'iife', globalName: 'catalogue', bundle: true, write: false,
});
const eda = {};
const { labParts, legacyDisplayParts, lab, logic, scope, hasLabController, buildSourceSimulation, legacyEnvironment }
	= compileFunction(compiled.outputFiles[0].text + '\nreturn catalogue;', ['eda'])(eda);
const { device, symbol } = lab.providers('system');
const { registry, targets, processors } = legacyEnvironment;
const controllers = labParts.filter(p => p.category.startsWith('主控'));
const wrap = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => ['getState_' + key, () => value]));

test('已装配引擎与主控库一一对应，完整封装、示例模块和虚拟端口分开检索', async () => {
	const all = [...labParts, ...legacyDisplayParts, logic, scope];
	const ids = all.flatMap(p => [p.deviceId, p.symbolId]);
	assert.ok(ids.every(id => /^[a-f0-9]{32}$/.test(id)));
	assert.equal(new Set(ids).size, ids.length);
	assert.equal(new Set(labParts.map(p => p.name)).size, labParts.length);
	for (const [type, list] of [['mcu', controllers], ['sensor', labParts.filter(p => p.category === '传感器')],
		['storage', labParts.filter(p => p.category === '存储器')], ['display', labParts.filter(p => p.category === '显示屏')]]) {
		const expected = registry.entries('device').filter(([, d]) => d.category === type).map(([id]) => id);
		assert.deepEqual(list.map(p => p.model).sort(), expected.sort());
	}
	for (const [name, count] of Object.entries({
		'主控 · 完整封装': 31, '主控 · 示例模块': 2, '主控 · ESP 虚拟转接': 7,
		'主控 · STM32 GPIO 调试': 242, '主控 · STM32 整机调试': 54,
		'传感器': 5, '仪器仪表': 3, '通信': 2, '存储器': 1, '显示屏': 2,
	})) {
		const query = { classification: [name] };
		for (const api of [device, symbol]) {
			const first = await api.getList({ query, pageSize: 7 });
			assert.equal(first.count, count, name);
			assert.equal(first.lists.length, Math.min(7, count));
			assert.ok(first.lists.every(p => p.classification[0] === name));
		}
	}
	for (const [wd, category] of [
		['STM32F429IGT6', '主控 · 完整封装'], ['C8734', '主控 · 完整封装'],
		['STM32F429IG', '主控 · 示例模块'], ['ESP32-P4 rev3', '主控 · ESP 虚拟转接'],
		['STM32F100C4', '主控 · STM32 GPIO 调试'], ['STM32F103CB', '主控 · STM32 整机调试'],
	]) {
		const match = await device.getList({ query: { wd, classification: [category] } });
		assert.equal(match.count, 1, wd);
	}
});

function readPins(rows) {
	const names = new Map(), numbers = new Map();
	for (const [type, , parent, key, value] of rows) {
		if (type !== 'ATTR') continue;
		if (key === 'NAME') names.set(parent, value);
		if (key === 'NUMBER') numbers.set(parent, value);
	}
	return rows.filter(r => r[0] === 'PIN').map(([, id, , , X, Y]) => (
		{ PinNumber: numbers.get(id), PinName: names.get(id), X, Y }
	));
}

// Feed the native reader only placed symbols and ordinary 3V3, GND and GPIO
// wires. Target.terminal values are checked after board reconstruction.
async function mount(spec, offset) {
	const entry = await device.getDetail(spec.deviceId);
	const definition = registry.get('device', spec.model);
	const target = targets.get(spec.model);
	processors.get(target.engine, target.id);
	const rows = (await entry.symbol.data.text()).trim().split('\n').map(r => JSON.parse(r));
	const pins = readPins(rows);
	assert.equal(entry.symbol.uuid, spec.symbolId);
	assert.equal(new Set(pins.map(p => p.PinNumber)).size, pins.length, spec.name);
	assert.equal(new Set(pins.map(p => p.X + ',' + p.Y)).size, pins.length, spec.name);
	if (spec.compact) assert.equal(spec.category, '主控 · 示例模块');
	else assert.equal(pins.length, definition.pins.length, spec.name);
	assert.equal(spec.category === '主控 · 完整封装', definition.match.footprint !== 'virtual');
	const placed = wrap({
		PrimitiveId: 'chip', UniqueId: 'chip', ComponentType: 'part', Designator: 'U1', OtherProperty: entry.attributes,
		X: 0, Y: 0, Mirror: false, Rotation: 0, Component: { uuid: entry.uuid }, Symbol: { uuid: entry.symbol.uuid },
	});
	assert.ok(hasLabController([placed]), spec.name);
	const parts = [placed], wires = [], pads = new Map([['chip', pins.map(wrap)]]);
	const pinInfoMap = {};
	const signals = new Map();
	const group = new Set([...target.terminals.values()].slice(offset, spec.compact ? undefined : offset + 64));
	for (const { PinNumber, PinName, X, Y } of pins) {
		const pin = definition.pins.find(p => p.number === PinNumber);
		assert.equal(PinName, pin.label, spec.name + ' ' + PinNumber);
		const power = target.power.includes(+PinNumber);
		const ground = target.ground.includes(+PinNumber);
		const io = target.terminals.get(pin.role);
		if (!power && !ground && !group.has(io)) continue;
		const end = X + Math.sign(X) * 20;
		const Net = power ? '3V3' : ground ? 'GND' : pin.role;
		wires.push(wrap({ PrimitiveId: 'w' + PinNumber, Net, Line: [[X, Y, end, Y]] }));
		if (io !== undefined) signals.set(io, Net);
		pinInfoMap[PinNumber] = { number: PinNumber, name: PinName, net: Net };
	}
	for (const { PinNumber, PinName } of pins)
		pinInfoMap[PinNumber] ??= { number: PinNumber, name: PinName, net: '' };
	const page = { uuid: 'page', tabId: 'sheet', documentType: 1, parentProjectUuid: 'p' };
	eda.dmt_Project = { getCurrentProjectInfo: () => ({ uuid: 'p' }) };
	eda.dmt_SelectControl = { getCurrentDocumentInfo: () => page };
	eda.dmt_Schematic = { getAllSchematicPagesInfo: () => [{ uuid: 'page', parentSchematicUuid: 's' }] };
	eda.sch_PrimitiveComponent = { getAll: () => parts, getAllPinsByPrimitiveId: id => pads.get(id) };
	eda.sch_PrimitiveWire = { getAll: () => wires };
	eda.sch_ManufactureData = { getNetlistFile: () => new Blob([JSON.stringify({ components: {
		chip: { props: entry.attributes, pinInfoMap },
	} })]) };
	const { board } = await buildSourceSimulation(page);
	assert.equal(board.mcu.profile, spec.model);
	assert.deepEqual(board.gpio, signals, spec.name);
	assert.ok(signals.size > 0, spec.name);
	if (!spec.compact) assert.equal(signals.size, group.size);
}

test('所有主控逐个从原生符号接入供电并回读 GPIO，核对实际编号、端子和引擎', async () => {
	// The solver accepts at most 128 independent unknown nodes. Exercise
	// every GPIO across batches, preserving all registered supply pins.
	for (const spec of controllers) {
		for (let i = 0; i < (spec.compact ? 1 : targets.get(spec.model).terminals.size); i += 64)
			await mount(spec, i);
	}
});
