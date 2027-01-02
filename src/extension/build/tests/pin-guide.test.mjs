import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';

const html = readFileSync(new URL('../../iframe/pin-guide.html', import.meta.url), 'utf8');
const compiled = await build({
	stdin: {
		resolveDir: fileURLToPath(new URL('../../src/', import.meta.url)),
		contents: `
			export { showPinGuide } from './pin-guide.ts';
			export { labParts } from './lab-parts.ts';
			export { scope, logic, instrumentProperties } from './instrument-library.ts';
		`,
	},
	define: { COSIM_F429: 'true', COSIM_PIN_ENGINES: 'true', COSIM_DEBUG: 'true' },
	format: 'iife', globalName: 'guide', bundle: true, write: false,
});
const load = compileFunction(compiled.outputFiles[0].text + '\nreturn guide;', ['eda']);
function host() {
	// No drawing, no active controller, no wire, firmware or network API.
	const listeners = new Map(), frames = new Map(), messages = [];
	let item, pins;
	const doc = { documentType: 1, tabId: 'tab', uuid: 'page', parentProjectUuid: 'test-project' };
	const eda = {
		dmt_Project: { getCurrentProjectInfo: () => assert.fail('不能依赖半离线工程查询接口') },
		dmt_SelectControl: { getCurrentDocumentInfo: () => doc },
		sch_PrimitiveComponent: {
			get: id => id === 'selected' ? item : undefined,
			getAllPinsByPrimitiveId: id => { assert.equal(id, 'selected'); return pins; },
		},
		sch_PrimitiveAttribute: {
			get: id => id === 'caption' ? { getState_Key: () => 'Designator', getState_ParentPrimitiveId: () => 'selected' } : undefined,
		},
		sys_Window: { getViewportSize: () => ({ width: 1024, height: 768 }) },
		sys_IFrame: {
			isIFrameAlreadyExist: id => frames.has(id),
			showIFrame: id => frames.has(id),
			openIFrame: (path, width, height, id, options) => {
				assert.equal(path, '/iframe/pin-guide.html');
				assert.equal(id, 'preludePinGuide');
				assert.equal(options.grayscaleMask, false);
				frames.set(id, options);
				return true;
			},
		},
		sys_MessageBus: {
			publish: (topic, data) => { assert.equal(topic, 'prelude-pin-guide-state-v1'); messages.push(data); },
			subscribe: (topic, fn) => {
				assert.equal(topic, 'prelude-pin-guide-request-v1');
				assert.equal(listeners.size, 0);
				listeners.set(topic, fn);
				return { cancel: () => listeners.delete(topic) };
			},
		},
	};
	const guide = load(eda);
	const catalogue = [...guide.labParts, guide.logic, guide.scope];
	function select(spec, props, ref = 'Part_72') {
		const properties = props ?? (spec.attributes ? spec.attributes('test') : guide.instrumentProperties(spec, 'test'));
		item = { getState_Designator: () => ref, getState_OtherProperty: () => properties };
		pins = spec.pins.map(({ number, name }, i) => ({
			getState_PinNumber: () => number ?? String(i + 1), getState_PinName: () => name,
		}));
		return pins;
	}
	return { catalogue, frames, listeners, messages, select, show: guide.showPinGuide, eda, doc };
}

test('未接线也可查看全部主控、传感器和仪器，按当前图符脚号显示，不预选固件用途', async () => {
	const h = host();
	assert.equal(h.catalogue.length, 370);
	for (const part of h.catalogue) {
		h.select(part);
		assert.ok(await h.show('selected'), part.name);
		const guide = h.messages.at(-1);
		assert.equal(guide.ref, 'Part_72');
		assert.equal(guide.pins.length, part.pins.length, part.name);
		assert.ok(guide.pins.every(pin => pin.purpose !== '待核对' && pin.connection), part.name);
		for (const pin of guide.pins)
			assert.doesNotMatch(pin.connection, /\b(?:GPIO|IO|P[A-K])\d+|(?:U1|MQ1|OLED1|TH1)\./);
	}
	assert.equal(h.listeners.size, 1);
	assert.equal(h.frames.size, 1);
});

test('未编号器件、改名、部分端子和名称冲突按实际选择处理，窗口关闭会解绑', async () => {
	const h = host();
	const sensor = h.catalogue.find(p => p.name === 'SHT31');
	const pins = h.select(sensor, undefined, '');
	pins.splice(2);
	assert.ok(await h.show('caption'));
	const guide = h.messages.at(-1);
	assert.equal(guide.pins.length, 2);
	assert.match(guide.pins[1].connection, /0x44.*0x45/);
	assert.match(guide.pins[0].connection, /SDA.*上拉/);
	assert.equal(guide.ref, '未编号');
	pins[0].getState_PinName = () => 'different';
	await h.show('selected');
	assert.equal(h.messages.at(-1).pins[0].purpose, '待核对');
	h.select(sensor, { 'Supplier Part': 'C80862' }, '用户定义的名称');
	await h.show('selected');
	await h.listeners.values().next().value({ type: 'snapshot' });
	assert.equal(h.messages.at(-1).ref, '用户定义的名称');
	h.frames.get('preludePinGuide').buttonCallbackFn('close');
	assert.equal(h.listeners.size, 0);
	h.select(sensor, { Value: 'SHT31' });
	assert.equal(await h.show('selected'), false);
	assert.equal(await h.show('wire'), false);
});

test('切换工程、文档和标签时丢弃过期的引脚读取结果，包括原地复用的宿主文档对象', async () => {
	for (const patch of [{ parentProjectUuid: 'other' }, { uuid: 'new-page' }, { tabId: 'new-tab' }, { documentType: 3 }]) {
		const h = host();
		h.select(h.catalogue[0]);
		const original = h.eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId;
		h.eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId = id => { Object.assign(h.doc, patch); return original(id); };
		assert.equal(await h.show('selected'), false);
		assert.equal(h.messages.length, 0);
		assert.equal(h.frames.size, 0);
	}
});

test('窗口打开期间切页不推送旧引脚，切页后的快照请求也不会取得旧数据', async () => {
	const h = host();
	h.select(h.catalogue[0]);
	const open = h.eda.sys_IFrame.openIFrame;
	h.eda.sys_IFrame.openIFrame = (...args) => { h.doc.uuid = 'other'; return open(...args); };
	assert.equal(await h.show('selected'), false);
	await h.listeners.values().next().value({ type: 'snapshot' });
	assert.equal(h.messages.length, 0);
});

test('资料页使用独立消息主题，脚名和位号均按文本显示', () => {
	assert.doesNotThrow(() => compileFunction(html.split('<script>')[1].split('</script>')[0]));
	assert.match(html, /prelude-pin-guide-request-v1/);
	assert.match(html, /prelude-pin-guide-state-v1/);
	assert.doesNotMatch(html, /innerHTML|prelude-(?:control|telemetry)-v1|preludeFirmware/);
});
