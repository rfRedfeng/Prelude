import assert from 'node:assert/strict';
import test from 'node:test';
import { BindingPanel, loadBindings } from '../../src/binding-panel.ts';
import { fixture, part, pin, symbols } from './fixture.mjs';

function page() {
	const f = fixture();
	for (const ref of ['R1', 'R2'])
		part(f, ref).props.Symbol = 'same-symbol';
	return { symbols: symbols(f), components: f.components, wires: f.wires.map(([line, net]) => ({ line, net })) };
}
const flipped = { profile: 'generic.resistor', pins: { 1: '2', 2: '1' } };
const normal = { profile: 'generic.resistor', pins: { 1: '1', 2: '2' } };
const uid = 'instance-R1';
function fake(t) {
	const original = globalThis.eda;
	t.after(() => {
		if (original === undefined)
			delete globalThis.eda;
		else
			globalThis.eda = original;
	});
	const messages = [];
	const settings = new Map();
	const frames = new Map();
	const listeners = new Set();
	const applied = [];
	const scope = 'private-project:private-page';
	const raw = page();
	let size;
	const host = {
		get latest() { return messages.at(-1); },
		get size() { return size; },
		messages,
		settings,
		frames,
		listeners,
		applied,
		scope,
		raw,
		send: async (action) => {
			await Promise.all([...listeners].map(f => f(action)));
		},
		request: (type, options = {}) => {
			const { rows, token } = messages.findLast(s => s.rows);
			return host.send({ type, token, bindings: Object.fromEntries(rows.filter(r => r.choice).map(r => [r.uid, r.choice])), remember: [], ...options });
		},
		panel: (active = async () => true, apply = async (board, bindings) => { applied.push({ board, bindings }); }) => new BindingPanel(raw, scope, apply, active),
	};
	globalThis.eda = {
		sys_MessageBus: {
			subscribe(topic, f) {
				assert.equal(topic, 'prelude-map-control-v1');
				listeners.add(f);
				return { cancel: () => listeners.delete(f) };
			},
			publish(topic, value) {
				assert.equal(topic, 'prelude-map-state-v1');
				messages.push(structuredClone(value));
			},
		},
		sys_Window: { getViewportSize: () => ({ width: 1100, height: 710 }) },
		sys_IFrame: {
			isIFrameAlreadyExist: async id => frames.has(id),
			showIFrame: async id => frames.has(id),
			async modifyIFrame(id, props) {
				size = props;
				return frames.has(id);
			},
			async openIFrame(path, width, height, id, props) {
				assert.equal(path, '/iframe/bindings.html');
				assert.equal(frames.size, 0);
				frames.set(id, props);
				size = { width, height };
				return true;
			},
			closeIFrame: async id => frames.delete(id),
		},
		sys_Storage: {
			getExtensionUserConfig: key => settings.get(key),
			async setExtensionUserConfig(key, value) {
				settings.set(key, structuredClone(value));
				return true;
			},
		},
	};
	return host;
}

test('复用同一窗口，关闭后失效的请求不能写入，新窗口支持快照和尺寸限制', async (t) => {
	const h = fake(t);
	const panel = h.panel();
	await panel.open(uid);
	const token = h.latest.token;
	assert.equal(h.latest.selected, uid);
	assert.deepEqual(h.size, { width: 760, height: 540 });
	await panel.open('instance-D7');
	assert.equal(h.latest.selected, 'instance-D7');
	assert.equal(h.listeners.size, 1);
	await h.send({ type: 'resize', width: 100, height: 9999 });
	assert.deepEqual(h.size, { width: 540, height: 630 });
	await h.send({ type: 'resize', width: Number.NaN, height: 380 });
	assert.deepEqual(h.size, { width: 540, height: 630 });
	const [frame] = h.frames.values();
	h.frames.clear();
	frame.buttonCallbackFn('close');
	assert.equal(h.listeners.size, 0);
	await panel.open();
	await h.send({ type: 'snapshot' });
	assert.notEqual(h.latest.token, token);
	assert.equal(h.latest.rows.length, 7);
	await h.request('save', { token });
	assert.match(h.latest.error, /过期/);
	assert.equal(h.settings.size, 0);
	await panel.close();
	await panel.close();
	assert.equal(h.frames.size, 0);
	assert.equal(h.listeners.size, 0);
});

test('只保存实例，网络改名不丢失，工程、图页和引脚签名隔离，配置不含原图或固件', async (t) => {
	const h = fake(t);
	const panel = h.panel();
	part(h.raw, 'R1').props['Manufacturer Part'] = 'private-mpn';
	part(h.raw, 'D7').props['Manufacturer Part'] = 'missing-led';
	pin(h.raw, 'R1', 1).net = 'private-net';
	await panel.open();
	await h.request('save', { bindings: { [uid]: { ...flipped, firmware: 'private-file.bin' } } });
	assert.equal(h.latest.saved, true);
	assert.equal(h.latest.rows.find(r => r.ref === 'D7').origin, 'unbound');
	assert.equal(h.latest.rows.find(r => r.ref === 'R1').origin, 'manual');
	assert.equal(h.applied.length, 0);
	assert.equal(h.frames.size, 1);
	assert.doesNotMatch(JSON.stringify([...h.settings]), /private|instance-|same-symbol|firmware|net|mpn/);
	assert.deepEqual(Object.keys(loadBindings(h.raw, h.scope).templates), []);
	assert.equal(loadBindings(h.raw, 'another-page').manual[uid], undefined);
	pin(h.raw, 'R1', 1).net = 'new-net';
	assert.deepEqual(loadBindings(h.raw, h.scope).manual[uid], flipped);
	pin(h.raw, 'R1', 1).name = 'A';
	assert.equal(loadBindings(h.raw, h.scope).manual[uid], undefined);
	await h.request('apply', { bindings: {} });
	assert.match(h.latest.error, /未绑定/);
	assert.equal(h.applied.length, 0);
});

test('主动勾选模板，手工映射优先，撤销模板不清空本图实例', async (t) => {
	const h = fake(t);
	const panel = h.panel();
	await panel.open();
	await h.request('save', { bindings: { [uid]: flipped }, remember: [uid] });
	assert.equal(h.latest.saved, true);
	assert.equal(h.latest.rows.find(r => r.ref === 'R2').origin, 'template');
	assert.deepEqual(h.latest.rows.find(r => r.ref === 'R2').choice, flipped);
	assert.ok(h.latest.remembered.includes(uid));
	const other = new BindingPanel(h.raw, 'other', async () => {}, async () => true);
	assert.equal(other.state().rows.find(r => r.ref === 'R1').origin, 'template');
	await h.request('save', { bindings: { [uid]: normal, 'instance-R2': flipped } });
	assert.deepEqual(loadBindings(h.raw, h.scope).manual[uid], normal);
	assert.deepEqual(other.state().rows.find(r => r.ref === 'R1').choice, flipped);
	await h.request('save', { forget: [uid] });
	assert.equal(h.latest.saved, true);
	assert.deepEqual(h.latest.remembered, []);
	assert.deepEqual(h.latest.rows.find(r => r.ref === 'R2').choice, flipped);
	assert.equal(other.state().rows.find(r => r.ref === 'R1').origin, 'auto');
});

test('冲突、无稳定符号、重复脚和存储失败都保留窗口，不提交执行', async (t) => {
	const h = fake(t);
	await h.panel().open();
	await h.request('save', { remember: ['instance-D7'] });
	assert.match(h.latest.error, /稳定符号/);
	await h.request('save', { remember: [uid, 'instance-R2'], bindings: { [uid]: normal, 'instance-R2': flipped } });
	assert.match(h.latest.error, /冲突/);
	await h.request('save', { bindings: { [uid]: { ...normal, pins: { 1: '2', 2: '2' } } } });
	assert.match(h.latest.error, /重复/);
	globalThis.eda.sys_Storage.setExtensionUserConfig = async () => false;
	await h.request('apply');
	assert.match(h.latest.error, /保存绑定失败/);
	assert.equal(h.settings.size, 0);
	assert.equal(h.applied.length, 0);
	assert.equal(h.frames.size, 1);
});

test('页面切换、连点申请和应用失败都不重入，成功后才关闭', async (t) => {
	const h = fake(t);
	let active = false;
	const panel = h.panel(async () => active);
	await panel.open();
	await h.request('apply');
	assert.match(h.latest.error, /切换/);
	assert.equal(h.settings.size, 0);
	active = true;
	await Promise.all([h.request('apply'), h.request('apply')]);
	assert.equal(h.applied.length, 1);
	assert.equal(h.applied[0].board.mcu.ref, 'U9');
	assert.equal(Object.keys(h.applied[0].bindings).length, 7);
	assert.equal(h.frames.size, 0);
	assert.equal(h.listeners.size, 0);
	assert.deepEqual(Object.keys(loadBindings(h.raw, h.scope).manual), []);
	await h.panel(undefined, async () => {
		throw new Error('重建失败');
	}).open();
	await h.request('apply');
	assert.match(h.latest.error, /重建失败/);
	assert.equal(h.frames.size, 1);
});

test('异步保存期间切换图页或关闭窗口不再应用到别的页面', async (t) => {
	const h = fake(t);
	let active = true;
	const panel = h.panel(async () => active);
	await panel.open();
	const save = globalThis.eda.sys_Storage.setExtensionUserConfig;
	globalThis.eda.sys_Storage.setExtensionUserConfig = async (key, value) => {
		active = false;
		return save(key, value);
	};
	const bindings = Object.fromEntries(h.latest.rows.filter(r => r.choice).map(r => [r.uid, r.choice]));
	bindings[uid] = flipped;
	await h.request('apply', { bindings });
	assert.match(h.latest.error, /已恢复原配置.*切换/);
	assert.equal(loadBindings(h.raw, h.scope).manual[uid], undefined);
	assert.equal(h.applied.length, 0);
	active = true;
	globalThis.eda.sys_Storage.setExtensionUserConfig = async (key, value) => {
		await panel.close();
		return save(key, value);
	};
	await h.request('apply', { bindings });
	assert.equal(loadBindings(h.raw, h.scope).manual[uid], undefined);
	assert.equal(h.applied.length, 0);
	assert.equal(h.listeners.size, 0);
	await panel.open();
	assert.equal(h.latest.rows.length, 7);
});

test('供电配置只保存到此图此实例，不允许同符号自动套用和越界参数', async t => {
	const h=fake(t);
	const panel=h.panel();
	await panel.open(uid);
	const choice={profile:'prelude.dc',pins:{1:'1',2:'2'},power:{volts:12,limitMa:800,enabled:true,riseUs:300,precision:true}};
	await h.request('save',{bindings:{[uid]:choice},remember:[uid]});
	assert.match(h.latest.error,/仅可绑定到本实例/);
	assert.equal(h.settings.size,0);
	await h.request('save',{bindings:{[uid]:choice}});
	assert.equal(h.latest.saved,true);
	const {manual}=loadBindings(h.raw,h.scope);
	assert.equal(manual[uid].power.volts,12);
	assert.equal(manual[uid].power.precision,true);
	assert.equal(manual['instance-R2'],undefined);
	assert.equal(loadBindings(h.raw,'elsewhere').manual[uid],undefined);
	choice.power.volts=100;
	await h.request('save',{bindings:{[uid]:choice}});
	assert.match(h.latest.error,/volts/);
	assert.equal(loadBindings(h.raw,h.scope).manual[uid].power.volts,12);
	await panel.close();
});
