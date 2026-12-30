import assert from 'node:assert/strict';
import test from 'node:test';
import { mappedTarget, pack, transferPage } from '../../src/native.ts';
import { fixture, pin, symbols } from './fixture.mjs';

const page = { uuid: 'source', parentProjectUuid: 'p', tabId: 'source@p', documentType: 1 };
const match = { source: page.uuid, project: 'p', target: 'matched@p' };
const other = { source: 'other' };
const nextStep = /新建一张空白 SimulIDE 页.*回到原图.*更新\/转换到仿真/;
const wrap = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [`getState_${k}`, () => v]));

test('先找唯一同工程同源配对，没有时只选唯一已核验空白页', () => {
	const others = [{ ...match, project: 'q' }, { ...match, ...other }];
	assert.equal(mappedTarget(page, [...others, match], ['a', 'b']), match.target);
	assert.equal(mappedTarget(page, others, ['a']), 'a');
	assert.throws(() => mappedTarget(page, [match, { ...match, target: 'copy@p' }], ['a']), /多张.*配对/);
	assert.throws(() => mappedTarget(page, others, ['a', 'b']), /多张空白/);
	assert.throws(() => mappedTarget(page, others), nextStep);
});

// Exercise the real source reader and stop at the first possible write. The
// simulated SDK omits getCurrentDocumentInfo() on SimulIDE tabs like Pro 4.1.
function host(t, targets) {
	const original = globalThis.eda;
	t.after(() => {
		globalThis.eda = original;
	});
	t.mock.method(globalThis, 'setTimeout', fn => fn());
	const source = fixture();
	source.parts = source.parts.filter(p => !['K1', 'R9'].includes(p.pos[0]));
	delete source.components['instance-K1'];
	delete source.components['instance-R9'];
	const parts = symbols(source);
	let active = page.tabId;
	const visits = [];
	const writes = [];
	const current = () => targets[active] ?? {};
	const frame = () => current().frame ?? `frame-${active}`;
	function components() {
		if (active === page.tabId)
			return parts.map(p => wrap({ ComponentType: 'part', PrimitiveId: p.id, UniqueId: p.uid, Designator: p.ref, X: p.x, Y: p.y, Rotation: p.rotation, Mirror: p.mirror }));
		const tab = current();
		if (!tab.source && !tab.part)
			return [];
		const props = tab.source && pack({ project: 'p', source: tab.source, target: active, frame: frame(), ...tab.mapping });
		return [wrap({ ComponentType: 'part', OtherProperty: props })];
	}
	const sdk = {
		dmt_EditorControl: {
			getSplitScreenTree: () => ({ tabs: Object.keys(targets).map(tabId => ({ documentType: 9, tabId })) }),
			activateDocument: (tab) => {
				if (visits.includes(tab))
					targets[tab]?.revisit?.();
				active = tab;
				visits.push(tab);
				return true;
			},
		},
		dmt_SelectControl: { getCurrentDocumentInfo: () => active === page.tabId ? page : current().info },
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: current().project ?? 'p' }) },
		dmt_Schematic: { getAllSchematicPagesInfo: () => [{ uuid: page.uuid, parentSchematicUuid: 'schematic' }] },
		lib_LibrariesList: { getSystemLibraryUuid: () => 'library' },
		lib_Device: { getByLcscIds: () => [{ name: 'ESP32-C3-WROOM-02-N4' }] },
		sch_ManufactureData: { getNetlistFile: () => new Blob([JSON.stringify({ components: source.components })]) },
		sch_PrimitiveComponent: {
			getAll: kind => kind ? components() : [wrap({ ComponentType: 'sheet', PrimitiveId: frame() }), ...components()],
			getAllPinsByPrimitiveId: id => parts.find(p => p.id === id).pins.map(p => wrap({ PinNumber: p.number, X: p.x, Y: p.y })),
			create: () => {
				writes.push(active);
				throw new Error('到达首个写入点');
			},
		},
	};
	for (const kind of ['Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Text', 'Wire', 'Attribute'])
		sdk[`sch_Primitive${kind}`] = { getAll: () => current()[kind] ?? [] };
	globalThis.eda = sdk;
	return { visits, writes, source };
}

for (const simulation of [false, 'standalone']) {
	test(`对称分压器在${simulation ? '独立联算转换时保留模拟量' : '普通直流转换时阻止未定义电平'}`, async (t) => {
		const { source, writes } = host(t, { 'new@p': {} });
		pin(source, 'R1', 1).net = '3V3';
		pin(source, 'R2', 1).net = 'GND';
		pin(source, 'R2', 2).net = 'A';
		await assert.rejects(transferPage(page, simulation), simulation ? /到达首个写入点/ : /不确定区/);
		assert.deepEqual(writes, simulation ? ['new@p'] : []);
	});
}

test('跳过异工程、其他实验、器件、文字和隐藏导线，在唯一空白页开始转换', async (t) => {
	const { visits, writes } = host(t, {
		'other@p': other,
		'blank@q': {},
		'part@p': { part: true },
		'text@p': { Text: [{}] },
		'wire@p': { Wire: [{}] },
		'hidden@p': { Attribute: [wrap({ Key: 'Relevance', ParentPrimitiveId: 'wire' })] },
		'new@p': { Attribute: [wrap({ Key: 'Relevance', ParentPrimitiveId: 'frame-new@p' })] },
	});
	await assert.rejects(transferPage(page), /到达首个写入点/);
	assert.ok(!visits.includes('blank@q'));
	assert.deepEqual(visits.slice(-2), [page.tabId, 'new@p']);
	assert.deepEqual(writes, ['new@p']);
});

test('同源配对优先于空白页，布局改变时也不擅自转到另一张图', async (t) => {
	const { visits, writes } = host(t, { 'a@p': {}, 'matched@p': match, 'other@p': other });
	await assert.rejects(transferPage(page), /布局已改变/);
	assert.deepEqual(visits.slice(-2), [page.tabId, match.target]);
	assert.deepEqual(writes, []);
});

for (const [name, targets, message] of [
	['没有同工程仿真页', { 'other@q': {} }, nextStep],
	['只有一个旧实验', { 'other@p': other }, nextStep],
	['只有未配对的现有器件', { 'manual@p': { part: true } }, nextStep],
	['多张空白', { 'a@p': {}, 'b@p': {} }, /多张空白/],
	['重复配对', { 'a@p': match, 'b@p': match, 'new@p': {} }, /多张.*配对/],
	['配对图框不符', { 'a@p': { ...match, mapping: { frame: 'old' } }, 'new@p': {} }, /图框或配对/],
	['实际激活页不符', { 'a@p': { info: { documentType: 9, tabId: 'b@p' } } }, /未切换/],
	['实际工程不符', { 'a@p': { project: 'q' } }, /未切换/],
	['再次激活图框改变', { 'other@p': other, 'a@p': { revisit() { this.frame = 'swapped'; } } }, /图框或配对/],
	['再次激活出现文字', { 'other@p': other, 'a@p': { revisit() { this.Text = [{}]; } } }, nextStep],
	['再次激活丢失绑定', { 'other@p': other, 'a@p': { ...match, revisit() { this.source = undefined; } } }, /图框或配对/],
]) {
	test(`${name}时拒绝写入`, async (t) => {
		const { writes } = host(t, targets);
		await assert.rejects(transferPage(page), message);
		assert.deepEqual(writes, []);
	});
}

for (const [name, mapping, message] of [
	['可移植副本仍需校验布局', { project: '@portable', target: 'matched' }, /布局已改变/],
	['导入副本的目标页不符', { project: '@portable', target: 'another' }, /图框或配对/],
	['导入副本的源页不符', { project: '@portable', target: 'matched', source: 'another' }, /图框或配对/],
	['导入副本的图框不符', { project: '@portable', target: 'matched', frame: 'another' }, /图框或配对/],
	['其他工程的已有绑定', { project: 'q', target: 'matched@q' }, /图框或配对/],
]) {
	test(name, async (t) => {
		const { writes } = host(t, { 'matched@p': { ...match, mapping } });
		await assert.rejects(transferPage(page), message);
		assert.deepEqual(writes, []);
	});
}
