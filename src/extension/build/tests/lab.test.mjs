import assert from 'node:assert/strict';
import test from 'node:test';
import { labNetwork, readLabWires } from '../../src/lab-network.ts';
import { NativePage, pairedFrame } from '../../src/native.ts';
import { labC3, labSht } from '../../src/lab-parts.ts';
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
		sch_PrimitiveComponent: { getAll: () => [{ getState_OtherProperty: () => labC3.attributes('system') }] },
		sch_PrimitiveWire: { getAll: () => [], getAllPrimitiveId: () => [], get: () => [] },
		sch_PrimitiveAttribute: { getAll: () => [{ getState_Key: () => 'Relevance', getState_ParentPrimitiveId: () => 'missing' }] },
	};
	await assert.rejects(pairedFrame(() => false), /本页主控导入固件/);
	await assert.rejects(readLabWires(), /导线无法完整回读/);
});

test('独立页实际接点识别，T 接导通，交叉与同名断线分离', () => {
	const n = labNetwork([[0, 0, 100, 0], [25, -15, 25, 15], [50, 0, 50, 10], [70, 10, 120, 10]].map(line => ({ line, net: 'SDA' })));
	assert.equal(n.wires.length, 3);
	assert.equal(n.net(0, 0), n.net(50, 10));
	assert.notEqual(n.net(0, 0), n.net(25, -15));
	assert.notEqual(n.net(120, 10), n.net(50, 10));
	assert.throws(() => n.net(25, 0), /交叉/);
	n.power(50, 10, '3V3', 'V8');
	assert.equal(n.net(0, 0), '3V3');
	assert.throws(() => n.power(100, 0, 'GND', 'G1'), /短路/);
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
