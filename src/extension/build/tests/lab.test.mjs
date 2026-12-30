import assert from 'node:assert/strict';
import test from 'node:test';
import { labNetwork, readLabWires } from '../../src/lab-network.ts';
import { NativePage, pairedFrame } from '../../src/native.ts';
import { labC3, labGenerator, labSht } from '../../src/lab-parts.ts';
import { assertLabItems } from '../../src/lab-page.ts';

test('关闭最后一张仿真页时正确离开，仍在原页时读图失败必须报告', async (t) => {
	const before = globalThis.eda;
	t.after(() => { globalThis.eda = before; });
	const tabs = [{ tabId: 'start', documentType: -1 }];
	const fail = () => { throw new Error('模拟图框读取失败'); };
	globalThis.eda = {
		dmt_EditorControl: { getSplitScreenTree: () => ({ tabs }) },
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'demo' }) },
		sch_PrimitiveComponent: { getAllPrimitiveId: fail, getAll: fail },
	};
	const view = new NativePage({ project: 'demo', target: 'sim@demo', frame: 'sheet', direct: true }, {}, {});
	assert.equal(await view.active(), false);
	assert.equal(await view.active(true), false);
	tabs.push({ tabId: 'sim@demo', documentType: 9 });
	await assert.rejects(view.active(), /读取失败/);
	await assert.rejects(view.active(true), /读取失败/);
});

test('课堂页无会话时提示从本页加载固件，关联线号漏读时拒绝空图', async (t) => {
	const before = globalThis.eda;
	t.after(() => { globalThis.eda = before; });
	globalThis.eda = {
		sch_PrimitiveComponent: { getAll: kind => [
			...(kind ? [] : [{ getState_ComponentType: () => 'sheet', getState_PrimitiveId: () => 'frame-1' }]),
			{ getState_ComponentType: () => 'part', getState_OtherProperty: () => labC3.attributes('system') },
		] },
		sch_PrimitiveWire: { getAll: () => [], getAllPrimitiveId: () => [], get: () => [] },
		sch_PrimitiveAttribute: { getAll: () => [{ getState_Key: () => 'Relevance', getState_ParentPrimitiveId: () => 'missing' }] },
	};
	await assert.rejects(pairedFrame(() => false), /本页主控导入固件/);
	await assert.rejects(readLabWires(), /导线无法完整回读/);
	assert.equal((await readLabWires(new Set(['missing']))).size, 0);
	const wire = { getState_PrimitiveId: () => 'missing' };
	globalThis.eda.sch_PrimitiveWire.get = key => Array.isArray(key) ? undefined : wire;
	assert.equal((await readLabWires()).get('missing'), wire);
});

test('独立页实际接点识别，T 接导通，未标记的断线和交叉分离', () => {
	const n = labNetwork([[0, 0, 100, 0], [25, -15, 25, 15], [50, 0, 50, 10], [70, 10, 120, 10]].map(line => ({ line })));
	assert.equal(n.wires.length, 3);
	assert.equal(n.net(0, 0), n.net(50, 10));
	assert.notEqual(n.net(0, 0), n.net(25, -15));
	assert.notEqual(n.net(120, 10), n.net(50, 10));
	assert.throws(() => n.net(25, 0), /交叉/);
	n.power(50, 10, '3V3', 'V8');
	assert.equal(n.net(0, 0), '3V3');
	assert.throws(() => n.power(100, 0, 'GND', 'G1'), /短路/);
});

test('原生网络标签连接分区短线，缺少标签或引脚与线端有间隙时保持断开', () => {
	const graph = labNetwork([
		{ line: [0, 0, 40, 0], label: 'I2C_SDA' },
		{ line: [80, 20, 120, 20], label: 'I2C_SDA' },
		{ line: [80, 5, 120, 5], label: 'I2C_SCL' },
		{ line: [80, 40, 120, 40] },
	]);
	assert.equal(graph.net(0, 0), graph.net(80, 20));
	assert.equal(graph.net(80, 20), 'I2C_SDA');
	assert.notEqual(graph.net(80, 5), graph.net(80, 20));
	assert.notEqual(graph.net(80, 40), graph.net(80, 20));
	assert.equal(graph.net(79, 20), '');
	assert.throws(() => labNetwork([
		{ line: [0, 0, 20, 0], label: 'I2C_SDA' },
		{ line: [20, 0, 40, 0], label: 'SPI_CS' },
	]), /两个网络标记/);
});

test('器件库按模型脚号供给实际端点，缺少主控或混入工程图标记必须拒绝', () => {
	const items = [labC3, labSht].map((spec, index) => {
		const pins = spec.source.trim().split('\n').map(line => JSON.parse(line)).filter(r => r[0] === 'PIN');
		assert.equal(pins.length, index ? 9 : 19);
		assert.equal(new Set(pins.map(row => [row[4], row[5]].join(','))).size, pins.length);
		const attrs = spec.attributes('system');
		assert.ok(attrs.Value && attrs['SimulIDE Params']);
		assert.equal(attrs.CosimPageV2, undefined);
		return { getState_OtherProperty: () => attrs };
	});
	assertLabItems(items);
	assert.throws(() => assertLabItems(items.slice(1)), /主控/);
	for (const key of ['CosimUID', 'CosimDraft', 'CosimPageV2'])
		assert.throws(() => assertLabItems([...items, { getState_OtherProperty: () => ({ [key]: 'old' }) }]), /工程/);
});

test('信号发生器在课堂库中注册 OUT 和 GND，采用现有仿真监视符号', () => {
	const entries = labGenerator.source.trim().split('\n').map(line => JSON.parse(line));
	assert.equal(entries.filter(row => row[0] === 'PIN').length, 2);
	assert.deepEqual(entries.filter(row => row[0] === 'ATTR' && row[3] === 'NAME').map(row => row[4]), ['OUT', 'GND']);
	const attributes = labGenerator.attributes('system');
	assert.equal(attributes['Sim Model Title'], 'PRV');
	assert.equal(attributes['Cosim Device'], 'prelude.signal-generator.v1');
});

test('传感器及存储器右侧脚名位于框内，脚号留在线侧', async () => {
	const { labParts } = await import('../../src/lab-parts.ts');
	const parts = labParts.filter(part => part.category === '传感器' || part.category === '存储器');
	assert.deepEqual(parts.map(p => p.name), ['SHT31', 'BH1750', 'BMP280', 'DHT11', 'L3GD20', 'W25Q32JV']);
	for (const part of parts) {
		const rows = part.source.trim().split('\n').map(line => JSON.parse(line));
		for (const pin of rows.filter(row => row[0] === 'PIN' && row[7] === 180)) {
			const attrs = rows.filter(row => row[0] === 'ATTR' && row[2] === pin[1]);
			const name = attrs.find(row => row[3] === 'NAME');
			const number = attrs.find(row => row[3] === 'NUMBER');
			assert.equal(name[10], 'pinL');
			assert.ok(name[7] + name[4].length * 5 < part.width, part.name + ' ' + name[4]);
			assert.ok(number[7] > part.width && number[8] > name[8], part.name + ' ' + number[4]);
			const anchor = part.pins.find(item => item.number === number[4]);
			assert.deepEqual([pin[4], pin[5]], [anchor.x, anchor.y]);
		}
	}
});

test('原生 GND 标记连接同名短线，仍需接入真实地，拒绝悬空或冲突的标记', () => {
	const lines = [{ line: [0, 0, 5, 0] }, { line: [20, 0, 25, 0], label: 'GND' }];
	const flag = { x: 5, y: 0, name: 'GND' };
	const graph = labNetwork(lines, [flag]);
	assert.equal(graph.net(0, 0), graph.net(25, 0));
	assert.notEqual(graph.net(0, 0), 'GND');
	graph.power(25, 0, 'GND', 'G1');
	assert.equal(graph.net(0, 0), 'GND');
	assert.throws(() => labNetwork(lines, [{ ...flag, x: 6 }]), /端点/);
	assert.throws(() => labNetwork(lines, [{ ...flag, x: 20, name: '3V3' }]), /两个网络/);
});
