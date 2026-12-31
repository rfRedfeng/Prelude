import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import JSZip from 'jszip';
import { dualBoard } from './dual-board.mjs';
import { fixture, pin, snapshot, symbols } from './fixture.mjs';
import { OfflineBroker } from './mqtt-broker.mjs';
import { dividerPage, powerOnlyPage, sharedOutputPage } from './standalone-pages.mjs';

const config = JSON.parse(readFileSync('extension.json'));
const profile = process.env.PRELUDE_PROFILE ?? 'marketplace';
const compat = profile === 'compat';
const fork = true;
async function bindImage(h, action = 'local') {
	const mcu = { uid: h.readings.mcuUid };
	const slot = h.readings.panels.indexOf(mcu.uid);
	assert.ok(slot >= 0, '需要先打开目标芯片面板');
	await h.control({ type: 'firmware', action, slot, uid: mcu.uid });
}

async function placeMeter(context, ref = 'LA1', nets = [], x = 1800, y = 1450) {
	const { h, parts, wires } = context;
	const { instrumentProperties, logic, scope } = await import('../../src/instrument-library.ts');
	const spec = ref.startsWith('SC') ? scope : logic;
	const id = 'placed-' + ref;
	parts.set(id, { PrimitiveId: id, ComponentType: 'part', Designator: ref,
		X: x, Y: y, AddIntoBom: true, AddIntoPcb: true, OtherProperty: instrumentProperties(spec, 'system') });
	nets.forEach((net, i) => {
		const wire = [...wires.values()].find(w => w.getState_Net() === net);
		assert.ok(wire, net);
		const line = wire.getState_Line();
		const [u, v] = line.flat().slice(0, 2);
		const lane = x - 35 - i * 15;
		line.push([u, v, u, y - i * 10], [u, y - i * 10, lane, y - i * 10], [lane, y - i * 10, x, y - i * 10]);
	});
	h.edit('create');
	return parts.get(id);
}

async function pickMeter(h, id) {
	h.selected = [id];
	await h.mouse('selected');
	await h.mouse('selected');
}
const f429 = true;
const zip = await JSZip.loadAsync(readFileSync(`build/dist/${profile}/Prelude-v${config.version}.eext`), { checkCRC32: true });
const bundle = await zip.file('dist/index.js').async('string');
const demo = await zip.file('dist/leds.bin').async('uint8array');
const wrap = fields => Object.fromEntries(Object.entries(fields).map(([k, v]) => [`getState_${k}`, () => v]));

test('独立安装包沿用项目版本号', async () => {
	const manifest = JSON.parse(await zip.file('extension.json').async('string'));
	assert.equal(manifest.version, config.version);
	if (fork)
		assert.equal(manifest.displayName, 'Prelude');
});

test('多面板全部入口与成包文件、窗口编号和独立日志模式一致', async (t) => {
	const { openMonitor, openLog } = await import('../../src/monitor.ts');
	const original = globalThis.eda;
	t.after(() => { globalThis.eda = original; });
	let slot, path;
	globalThis.eda = {
		sys_Window: { getViewportSize: () => ({ width: 1366, height: 768 }) },
		sys_MessageBus: { subscribe: () => ({ cancel() {} }), publish() {} },
		sys_IFrame: {
			isIFrameAlreadyExist: () => false,
			openIFrame: (uri) => { path = uri; return true; },
			closeIFrame: () => true,
		},
	};
	async function check(expected) {
		assert.equal(path, expected);
		const html = await zip.file(expected.slice(1)).async('string');
		assert.ok(html.includes(`const slot=${slot};`), expected);
		if (/firmware|panel-|log-/.test(expected)) {
			assert.ok(html.includes(`const logOnly=${expected.includes('log-')};`), expected);
			assert.doesNotMatch(html, /\bid=["'](?:examples|choose|exampleInfo|debugPreset|debugPoints|meter|circuitReading|circuitPath|circuitVoltage|circuitCurrent)["']/, expected);
			for (const id of ['local', 'unload', 'debugStart', 'instruction', 'debugTarget', 'debugRun', 'debugStop'])
				assert.ok(html.includes(`id="${id}"`), expected + ' ' + id);
		}
	}
	for (slot = 0; slot < 16; slot++) {
		await openMonitor(slot, 'U1');
		await check(slot ? `/dist/panel-${slot}.html` : '/iframe/firmware.html');
		await openLog(slot, 'U1');
		await check(`/dist/log-${slot}.html`);
		for (const type of ['com', 'mqtt', 'scope', 'analyzer']) {
			const instrument = ['scope', 'analyzer'].includes(type);
			await openMonitor(slot, 'U1', instrument, instrument ? undefined : type, instrument ? type : undefined);
			await check(`/dist/${type}-${slot}.html`);
		}
	}
	assert.deepEqual(zip.file(/^(iframe\/displays|dist\/display-\d+)\.html$/), []);
	assert.doesNotMatch(bundle, /prelude-display-(ready-)?v2-|preludeDisplay\d/);
	await openMonitor(3, '电表', false, undefined, 'meter');
	assert.equal(path, '/iframe/meter.html');
	assert.ok(zip.file(path.slice(1)));
});

test('多面板旧窗口、资源缺失和宿主拒绝后回收编号，保留主控和并发窗口', async (t) => {
	const { PanelChannel } = await import('../../src/panel-channel.ts');
	const original = globalThis.eda;
	t.after(() => { globalThis.eda = original; });
	const devices = Array.from({ length: 20 }, (_, i) => ({ uid: 'p' + i, ref: 'U' + i }));
	const state = { prepared: { controllers: [{ part: devices[0] }] }, busy: true };
	const panels = new PanelChannel({ devices }, () => state);
	panels.slots = ['p0'];
	const opened = [], closed = [], messages = [];
	const fs = { getExtensionFile: () => undefined };
	const frames = {
		isIFrameAlreadyExist: () => false,
		openIFrame: path => { opened.push(path); return true; },
		closeIFrame: id => closed.push(id),
	};
	globalThis.eda = {
		sys_Window: { getViewportSize: () => ({ width: 1366, height: 768 }) },
		sys_FileSystem: fs,
		sys_IFrame: frames,
		sys_Message: { showToastMessage: text => messages.push(text) },
	};
	for (const { uid } of devices)
		await assert.rejects(panels.show(uid), /旧版.*重启 EDA/);
	assert.deepEqual(panels.slots, ['p0']);
	fs.getExtensionFile = name => name === 'extension.json' ? new Blob(['{}']) : undefined;
	await assert.rejects(panels.show('p1'), /panel-1\.html.*环境自检/);
	state.busy = false;
	await panels.receive({ type: 'logWindow', slot: 0, uid: 'p0' });
	assert.match(messages.at(-1), /固件日志.*log-0\.html.*环境自检/);
	state.busy = true;
	assert.deepEqual(opened, []);
	fs.getExtensionFile = () => new Blob(['html']);
	const open = frames.openIFrame;
	frames.openIFrame = () => { throw new Error('host rejected'); };
	await assert.rejects(panels.show('p2'), /panel-1\.html.*关闭旧面板/);
	let rejectFirst;
	frames.openIFrame = path => path.includes('panel-1')
		? new Promise(resolve => { rejectFirst = resolve; }) : open(path);
	const first = panels.show('p2');
	assert.equal(await panels.show('p3'), true);
	rejectFirst(false);
	await assert.rejects(first, /panel-1\.html/);
	assert.deepEqual(panels.slots, ['p0', '', 'p3']);
	frames.openIFrame = open;
	await Promise.all([panels.show('p4'), panels.show('p4')]);
	assert.deepEqual(panels.slots, ['p0', 'p4', 'p3']);
	assert.deepEqual(opened, ['/dist/panel-2.html', '/dist/panel-1.html']);
	const late = panels.show('p5');
	await panels.close();
	assert.equal(await late, undefined);
	assert.deepEqual(panels.slots, []);
	assert.deepEqual(closed.sort(), ['preludeFirmware1', 'preludeFirmware2', 'preludeFirmware3']);
});

function host(page) {
	const subscriptions = new Map();
	const preferences = new Map();
	const h = {
		page,
		marks: [],
		messages: [],
		selected: [],
		local: demo,
		pages: [{ uuid: 'page', parentSchematicUuid: 'sch1' }],
		doc: { tabId: 'test', uuid: 'page', parentProjectUuid: 'project', documentType: 1 },
	};
	const id = ref => symbols(page).find(s => s.ref === ref).id;
	const sdk = {
		dmt_Schematic: { getAllSchematicPagesInfo: () => h.pages },
		dmt_SelectControl: { getCurrentDocumentInfo: () => ({ ...h.doc }) },
		sch_ManufactureData: { getNetlistFile: () => new Blob([JSON.stringify({ components: page.components })]) },
		sch_PrimitiveComponent: {
			getAll: () => symbols(page).map(s => wrap({
				PrimitiveId: s.id,
				UniqueId: s.uid,
				Designator: s.ref,
				X: s.x,
				Y: s.y,
				Mirror: s.mirror,
				Rotation: s.rotation,
			})),
			getAllPinsByPrimitiveId: id => symbols(page).find(s => s.id === id).pins.map(p => wrap({ PinNumber: p.number, PinName: Object.values(page.components[symbols(page).find(s => s.id === id).uid].pinInfoMap).find(q => q.number === p.number).name, X: p.x, Y: p.y })),
		},
		sch_PrimitiveWire: { getAll: () => page.wires.map(([line, net]) => wrap({ Line: line, Net: net })) },
		sch_Event: {
			addPrimitiveEventListener: (_, kind, fn) => { h.edit = fn; },
			removeEventListener: () => { h.edit = undefined; },
			isEventListenerAlreadyExist: () => !!h.edit,
		},
		sch_SelectControl: {
			getAllSelectedPrimitives_PrimitiveId: () => h.selected,
			clearSelected: () => { h.selected = []; },
			doSelectPrimitives: (ids) => {
				h.selected = [...ids];
				return true;
			},
		},
		sys_Window: { getViewportSize: () => ({ width: 1422, height: 874 }) },
		sys_IFrame: {
			modifyIFrame: (id, props) => {
				Object.assign(h.windows.get(id), props);
				return true;
			},
			isIFrameAlreadyExist: id => h.windows?.has(id) ?? false,
			openIFrame: (path, width, height, id, props) => {
				h.window = { path, width, height, id, props };
				h.windows ??= new Map();
				h.windows.set(id, h.window);
				return true;
			},
			showIFrame: (id) => {
				if (!h.windows.has(id))
					return false;
				h.window = h.windows.get(id);
				return true;
			},
			closeIFrame: (id) => {
				h.windows.delete(id ?? h.window.id);
				h.window = undefined;
			},
		},
		sys_Storage: {
			getExtensionUserConfig: key => structuredClone(preferences.get(key)),
			setExtensionUserConfig: (key, value) => {
				preferences.set(key, structuredClone(value));
				return true;
			},
		},
		sys_MessageBus: {
			subscribe: (name, fn) => {
				subscriptions.set(name, fn);
				if (name === 'prelude-control-v1')
					h.control = fn;
				return { cancel: () => {
					if (subscriptions.get(name) === fn)
						subscriptions.delete(name);
					if (h.control === fn)
						h.control = undefined;
				} };
			},
			publish: (name, cmd) => {
				if (name === 'prelude-telemetry-v1-segment')
					h.segment = cmd;
				else if (name === 'prelude-telemetry-v1-analyzer' || name === 'prelude-telemetry-v1-scope') {
					if (cmd.analyzer) h.analyzerOnly = cmd;
					(h.instruments ??= new Map()).set(cmd.slot, cmd);
				}
				else if (name === 'prelude-telemetry-v1-scope-segment') h.segment = cmd;
				else if (name === 'prelude-telemetry-v1')
					h.readings = cmd;
				else if (name === 'prelude-map-state-v1')
					h.mapping = cmd;
				else return subscriptions.get(name)?.(cmd);
			},
		},
		sys_FileSystem: {
			getExtensionFile: async name => new Blob([await zip.file(name).async('uint8array')]),
			openReadFileDialog: () => h.local && new File([h.local], 'test.bin'),
		},
		dmt_EditorControl: {
			generateIndicatorMarkers: (marks, _, width, zoom, tab) => {
				assert.equal(zoom, false);
				assert.equal(tab, 'test');
				h.marks = marks;
				return !h.failDraw;
			},
			removeIndicatorMarkers: () => {
				h.marks = [];
				return true;
			},
		},
		sys_Dialog: { showInformationMessage: (text, title) => h.messages.push(`${title}\n${text}`) },
		sys_Message: { showToastMessage: text => h.messages.push(text) },
	};
	h.sdk = sdk;
	h.api = () => compileFunction(`${bundle}\nreturn edaEsbuildExportName;`, ['eda', 'setTimeout', 'clearTimeout', 'URL'])(
		sdk,
		(fn) => {
			h.tick = fn;
			return 1;
		},
		() => { h.tick = undefined; },
	);
	h.click = async (ref) => {
		h.selected = [id(ref)];
		await h.tick();
	};
	h.lit = (ref) => {
		const [a, b] = symbols(page).find(s => s.ref === ref).pins;
		return h.marks.some(m => m.type === 'circle' && m.x === (a.x + b.x) / 2 && m.y === (a.y + b.y) / 2);
	};
	return h;
}

test('包内全部菜单具备入口、许可完整、无工程快照或额外固件', async () => {
	const api = host(fixture()).api();
	const manifest = JSON.parse(await zip.file('extension.json').async('string'));
	const leaves = menu => menu.menuItems ? menu.menuItems.flatMap(leaves) : [menu];
	for (const item of Object.values(manifest.headerMenus).flat().flatMap(leaves))
		assert.equal(typeof api[item.registerFn], 'function', item.title);
	assert.match(await zip.file('dist/ESP-EMU-LICENSE').async('string'), /Apache License/);
	const coupled = Boolean(zip.file('dist/sim.wasm'));
	assert.equal(typeof api.couple, 'undefined');
	if (coupled) {
		assert.match(await zip.file('dist/SIM-LICENSE').async('string'), /GNU AFFERO GENERAL PUBLIC LICENSE/);
		assert.match(await zip.file('dist/SIM-NOTICE.txt').async('string'), /eext-simulation-with-simulide/);
		assert.equal(createHash('sha256').update(await zip.file('dist/sim.wasm').async('uint8array')).digest('hex'), '34f4572a8ad303b7867baa4125493afca9b227cba6038d5993ce31dcb82401f2');
	}
	const allowed = ['dist/cpu.wasm', 'dist/leds.bin', 'dist/sensor.bin', 'dist/sht31.wasm'];
	if (coupled) allowed.push('dist/sim.wasm');
	if (fork)
		allowed.push('dist/f429-bus-display.bin', 'dist/pwm-layout-c3.bin', 'dist/cat-typing-c3.bin', 'dist/c3.wasm', 'dist/mqtt-at.bin', 'dist/mqtt-map.bin', 'dist/mqtt-text.bin', 'dist/s3.wasm',
			'dist/stm32f103.wasm', 'dist/stm32f1-density.wasm', 'dist/thermal-s3.bin', 'dist/thermal-stm32f103.bin', 'dist/thermal.bin');
	if (fork && f429)
		allowed.push('dist/stm32f429.wasm', 'dist/stm32f4-density.wasm');
	assert.equal(bundle.includes('f411ce'), fork);
	assert.equal(bundle.includes('esp32s31'), fork);
	if (fork) {
		const pins = { ...JSON.parse(readFileSync('../kernel/families/assets.json')), ...JSON.parse(readFileSync('../kernel/stm32/machine/assets.json')) };
		for (const [name, digest] of Object.entries(pins)) {
			const file = 'dist/' + name;
			assert.equal(createHash('sha256').update(await zip.file(file).async('uint8array')).digest('hex'), digest);
			if (/\.(wasm|bin)$/.test(file)) allowed.push(file);
		}
	}
	assert.deepEqual(Object.keys(zip.files).filter(name => name.startsWith('dist/f429-')), ['dist/f429-bus-display.bin']);
	assert.doesNotMatch(bundle, /course(?:Demo|Mode|Save|Sensor)\b/);
	assert.deepEqual(Object.keys(zip.files).filter(n => /\.(?:bin|wasm|eprj3)$|p1\.json|^build\//.test(n)).sort(), allowed.sort());
});

test('自检逐项验证资源，损坏时诊断能指出文件且不写入项目数据', async () => {
	const h = host(fixture());
	const sdk = h.sdk;
	const api = h.api();
	sdk.lib_LibrariesList = { getSystemLibraryUuid: () => 'system', registerExtendLibrary: () => 'prelude' };
	sdk.sys_Environment = { getEditorCurrentVersion: () => '4.1.128' };
	const fs = sdk.sys_FileSystem;
	Object.assign(fs, { getEdaPath() {}, saveFileToFileSystem() {}, readFileFromFileSystem() {} });
	const initial = fs.getExtensionFile;
	await api.selfCheck();
	assert.match(h.messages.at(-1), /自检通过/);
	let report;
	fs.saveFile = async file => { report = JSON.parse(await file.text()); };
	fs.getExtensionFile = async path => path === 'dist/thermal.bin' ? new Blob(['bad']) : initial(path);
	await api.diagnose();
	assert.equal(report.ok, false);
	assert.deepEqual(report.issues, ['资源读取或校验失败 · thermal.bin']);
	assert.equal(typeof report.playbackMenu, 'boolean');
	assert.equal(typeof report.playbackState, 'boolean');
	assert.equal(report.checked + 1, JSON.parse(await zip.file('dist/resources.json').async('string')).assets.length);
	assert.doesNotMatch(JSON.stringify(report), /parentProjectUuid|tabId|userName|password|clientId|firmwareSummary/);
	fs.getExtensionFile = initial;
	await api.diagnose();
	assert.equal(report.ok, true);
});

test('成包绑定面板在隔离窗口内可独立加载缩放脚本', async () => {
	const html = await zip.file('iframe/bindings.html').async('string');
	const grip = readFileSync('iframe/sizing.js', 'utf8');
	assert.ok(html.includes(`<script>${grip}</script>`), '绑定窗口必须内联 sizing.js');
	assert.doesNotMatch(html, /\bsrc\s*=\s*["'][^"']*sizing\.js/i);
});

test('绑定和开始均不可绕过独立仿真页，原图不启动 CPU', async () => {
	const h = host(fixture());
	await h.api().runDemo();
	await h.api().runLocal();
	await h.api().step();
	assert.ok(!h.control && !h.tick && !h.marks.length);
	assert.match(h.messages.at(-1), /更新.*转换/);
});

test('多页原理图不能只转换局部', async () => {
	const h = host(fixture());
	h.pages.push({ uuid: 'other', parentSchematicUuid: 'sch1' });
	h.sdk.sys_Dialog.showConfirmationMessage = (_m, _t, _y, _n, cb) => cb(true);
	h.sdk.dmt_EditorControl.getSplitScreenTree = () => ({ tabs: [{ documentType: 9, tabId: 'sim@project' }] });
	await h.api().convertSheet();
	assert.match(h.messages.at(-1), /单页原理图/);
	assert.ok(!h.control && !h.tick);
});

test('安装包的转换入口在多候选时拒绝写入，用户取消不启动会话', async () => {
	const h = host(fixture());
	const api = h.api();
	let allowed = false;
	h.sdk.sys_Dialog.showConfirmationMessage = (_message, _title, _ok, _cancel, cb) => cb(allowed);
	h.sdk.dmt_EditorControl.getSplitScreenTree = () => ({
		tabs: ['a', 'b'].map(t => ({ documentType: 9, tabId: `${t}@project` })),
	});
	await api.convertSheet();
	assert.ok(!h.tick && !h.edit && !h.control && !h.messages.length);
	allowed = true;
	for (const type of ['Arc', 'Rectangle', 'Object', 'Bus', 'Polygon', 'Circle', 'Text'])
		h.sdk['sch_Primitive' + type] = { getAll: () => [] };
	const get = h.sdk.sch_PrimitiveComponent.getAll;
	h.sdk.sch_PrimitiveComponent.getAll = () => get().map(p => ({ ...p, getState_ComponentType: () => 'part' }));
	h.sdk.dmt_EditorControl.activateDocument = () => false;
	await api.convertSheet();
	assert.match(h.messages.at(-1), /无法返回原理图/);
	assert.ok(!h.tick && !h.edit && !h.control && !h.marks.length);
});

test('多图页只认唯一的同项目同源绑定，拒绝多张匹配或只有空白目标', async () => {
	const { mappedTarget } = await import('../../src/native.ts');
	const page = { uuid: 'sch', parentProjectUuid: 'p' };
	const match = { project: 'p', source: 'sch', target: 'paired' };
	const others = [{ ...match, project: 'other' }, { ...match, source: 'another' }];
	assert.equal(mappedTarget(page, [...others, match]), 'paired');
	assert.throws(() => mappedTarget(page, others), /配对/);
	assert.throws(() => mappedTarget(page, [match, { ...match, target: 'copy' }]), /配对/);
});

const switches = board => board.switches.map((_, i) => `<item itemtype="Switch" CircId="Switch-${40 + i}" Checked="false"/>`).join('');
const contact = (h, checked) => h.pull('COMPONENT_UPDATE', { updateCirID: 'Switch-40', attrInput: 'Checked', updateValueStr: checked });
async function paired(page, prepareDraft, preserveLibrary = false) {
	const h = host(page);
	const sdk = h.sdk;
	const { convert } = await import('../../src/board.ts');
	const { plan } = await import('../../src/devices.ts');
	const board = convert(symbols(page), page.components, page.wires.map(([line, net]) => ({ line, net })));
	const { devices } = plan(board);
	// Compute the simulated library's native body anchors before replacing
	// catalog parts. The plug-in only sees the edited source and its pins.
	const bindings = prepareDraft?.(page, board);
	const useLibrary = preserveLibrary || prepareDraft || board.controllers.length > 1 || board.sensors.length > 1;
	const originals = useLibrary ? symbols(page).map(s => ({ ...s, props: page.components[s.uid].props })) : [];
	const parts = new Map();
	const wires = new Map();
	let target = false;
	let writes = 0;
	const frames = [];
	const listeners = new Map();
	const source = sdk.sch_PrimitiveComponent;
	const frame = () => wrap({ ComponentType: 'sheet', PrimitiveId: target ? 'destination' : 'source' });
	const objects = () => Array.from(parts.values(), v => wrap(v));
	const write = () => {
		assert.ok(target);
		writes++;
	};
	sdk.dmt_Project = { getCurrentProjectInfo: () => ({ uuid: 'project' }) };
	const services = new Map();
	sdk.sys_MessageBus.rpcService = (name, fn) => services.set(name, fn);
	sdk.sys_MessageBus.rpcCall = async (name, arg) => services.get(name)?.(arg);
	h.libraryRegistrations = [];
	sdk.lib_LibrariesList = {
		getSystemLibraryUuid: () => 'system',
		registerExtendLibrary: async (name, providers) => {
			h.libraryRegistrations.push({ name, providers });
			return 'addon';
		},
	};
	sdk.lib_Device = { getByLcscIds: () => board.parts.map(p => ({ name: p.props['Manufacturer Part'], uuid: p.id })) };
	sdk.sys_Dialog.showConfirmationMessage = (_message, _title, _ok, _cancel, cb) => cb(true);
	sdk.dmt_EditorControl.getSplitScreenTree = () => ({ tabs: [{ documentType: 9, tabId: 'sim@project' }] });
	sdk.dmt_EditorControl.activateDocument = () => {
		target = true;
		h.doc = undefined;
		return true;
	};
	for (const type of ['Arc', 'Rectangle', 'Object', 'Bus', 'Polygon', 'Circle', 'Text', 'Attribute'])
		sdk[`sch_Primitive${type}`] = { getAll: () => [] };
	const labels = devices.flatMap((d, i) => d.model === 'SW'
		? [{
				PrimitiveId: `label-${i}`,
				ParentPrimitiveId: String(i),
				Key: 'Designator',
				Value: d.ref,
				X: d.x - 10,
				Y: d.y + (d.ref === 'SW3' ? 16 : 10),
				Rotation: 0,
				ValueVisible: true,
			}]
		: []);
	sdk.sch_PrimitiveAttribute = {
		getAll: id => labels.filter(a => a.ParentPrimitiveId === id).map(wrap),
		get: (id) => {
			const a = labels.find(a => a.PrimitiveId === id);
			return a && wrap(a);
		},
		modify: (id, patch) => {
			write();
			assert.deepEqual(Object.keys(patch), ['y']);
			const a = labels.find(a => a.PrimitiveId === id);
			a.Y = patch.y;
			return wrap(a);
		},
	};
	sdk.sch_PrimitiveComponent = {
		getAll: (kind) => {
			const components = target
				? objects()
				: source.getAll().map(p => ({
						...p,
						getState_ComponentType: () => 'part',
						getState_Component: () => useLibrary && { libraryUuid: 'source-library', uuid: page.components[p.getState_UniqueId()].props.Device },
						getState_SubPartName: () => 'A',
					}));
			return kind ? components : [frame(), ...components];
		},
		getAllPinsByPrimitiveId: (id) => {
			if (parts.get(id)?.OtherProperty['Cosim Instrument']) {
				const { X, Y } = parts.get(id);
				return (parts.get(id).Designator?.startsWith('SC') ? ['GND', 'CH1', 'CH2', 'CH3', 'CH4'] : ['GND', 'D0', 'D1', 'D2', 'D3']).map((PinName, i) => wrap({ X, Y: Y - i * 10, PinName, PinNumber: String(i + 1) }));
			}
			if (parts.get(id)?.OtherProperty['Sim Model Title'] === 'PRX') {
				const { X, Y } = parts.get(id);
				return [wrap({ X: X - 10, Y: Y + 5, PinName: '1', PinNumber: '1' })];
			}
			if (!target || parts.get(id)?.original)
				return source.getAllPinsByPrimitiveId(target ? parts.get(id).original.id : id);
			return devices[Number(id)].anchors.map(([X, Y], i) => wrap({ X, Y, PinNumber: String(i + 1), PinName: String(i + 1) }));
		},
		create: (device, X, Y, SubPartName, Rotation, Mirror, AddIntoBom, AddIntoPcb) => {
			write();
			const PrimitiveId = String(parts.size);
			const d = devices[Number(PrimitiveId)];
			// R1 and R2 may be distinct placements of the same library device.
			const original = device.libraryUuid === 'source-library'
				? originals.find(p => p.props.Device === device.uuid && p.x === X && p.y === Y)
				: board.parts.find(p => p.id === device.uuid);
			const v = { PrimitiveId, X, Y, SubPartName, Rotation, Mirror, AddIntoBom, AddIntoPcb, ComponentType: 'part', original, Component: { libraryUuid: device.libraryUuid, uuid: original?.props.Device }, Symbol: { uuid: original?.props.Symbol }, OtherProperty: original ? {} : { 'Sim Model': 'system', 'Sim Model Title': ({ V: 'Rail', G: 'Ground', R: 'Resistor', SW: 'Switch', LED: 'Led' })[d?.model], 'SimulIDE Params': '{}' } };
			if (!original && (d?.model === 'V' || d?.model === 'G'))
				v.Rotation = (360 - Rotation) % 360; // Pro 4.1.128 reads back counterclockwise.
			assert.notEqual(device.uuid, '1601d6195d2b4eafa8c0f3eb8f09ecd0', 'a Sim Model is not a library device');
			if (device.uuid === '451cd16ec75c4645a07ccb162c247728')
				v.OtherProperty = { 'Sim Model': '1601d6195d2b4eafa8c0f3eb8f09ecd0', 'Sim Model Title': 'PRX', 'SimulIDE Params': '{}' };
			if (device.libraryUuid === 'addon')
				v.OtherProperty = { 'Cosim Instrument': 'LA1-v1' };
			parts.set(PrimitiveId, v);
			return wrap(v);
		},
		modify: (id, patch) => {
			write();
			const v = parts.get(id);
			v.X = patch.x ?? v.X;
			v.Y = patch.y ?? v.Y;
			v.Rotation = patch.rotation ?? v.Rotation;
			v.OtherProperty = patch.otherProperty ?? v.OtherProperty;
			v.Designator = patch.designator || v.Designator;
			return wrap(v);
		},
		get: id => wrap(parts.get(id)),
		delete: async ids => ids.every(id => parts.delete(id)),
	};
	const sourceWires = sdk.sch_PrimitiveWire.getAll();
	sdk.sch_PrimitiveWire = {
		getAll: () => target ? [...wires.values()] : sourceWires,
		create: (Line, Net = '') => {
			write();
			const PrimitiveId = `wire${wires.size}`;
			const w = wrap({ PrimitiveId, Line, Net });
			wires.set(PrimitiveId, w);
			return w;
		},
		get: ids => ids.map(id => wires.get(id)),
		delete: async ids => ids.every(id => wires.delete(id)),
	};
	sdk.sch_SimulationEngine = { pushData: (kind, frame) => { if (kind === 'STREAM_DATA') frames.push(JSON.parse(frame)); } };
	sdk.sch_Event.addMouseEventListener = (tag, _, fn) => {
		listeners.set(tag, fn);
		h.mouse = fn;
	};
	sdk.sch_Event.addSimulationEnginePullEventListener = (tag, _, fn) => {
		listeners.set(tag, fn);
		h.pull = fn;
	};
	sdk.sch_Event.removeEventListener = tag => listeners.delete(tag);
	if (fork) {
		const startup = h.api();
		startup.activate('onStartupFinished');
		assert.equal(typeof h.pull, 'function');
	}
	const action = h.api().convertSheet();
	// Conversion awaits the editor tab activation delay before the tick timer.
	for (let i = 0; i < 50 && !h.tick; i++) await new Promise(resolve => setImmediate(resolve));
	assert.ok(h.tick, h.messages.join(' / '));
	h.tick();
	await action;
	assert.equal(wires.size, fork && prepareDraft ? 0 : page.wires.length, h.messages.join(' / '));
	const context = { h, sdk, devices, board, parts, wires, frames, listeners, writes: () => writes };
	if (prepareDraft)
		return { ...context, bindings };
	if (board.controllers.length > 1)
		return context;
	assert.equal(h.window, undefined);
	assert.equal(h.readings.phase, 'empty');
	await h.api().trace();
	assert.equal(h.window.path, '/iframe/firmware.html');
	assert.ok(h.window.props.x > 1000 && !h.window.props.grayscaleMask);
	assert.equal(h.readings.phase, 'empty');
	return context;
}
if (process.env.COSIM_PAGE && !fork) {
	test('成包菜单 · 目标页接管、原生开关与灯、恢复和释放', async () => {
		const { h, devices, board, frames, listeners, writes } = await paired(snapshot());
		const initial = writes();
		const idle = async (phase) => {
			await h.tick();
			await h.control('snapshot');
			assert.equal(h.readings.phase, phase);
			assert.equal(h.readings.us, 0);
			assert.equal(h.readings.uart, '');
			assert.equal(h.readings.trace.length, 0);
			assert.ok(h.readings.leds.every(p => p.ma === null && !p.lit));
			assert.ok(h.readings.switches.every(p => p.closed === null));
		};
		await h.api().runLocal();
		await h.control('start');
		await h.api().step();
		await idle('armed');
		await h.control('unload');
		await idle('empty');
		await h.api().runDemo();
		await idle('armed');
		const xml = switches(board) + board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${20 + i}"/>`).join('');
		h.pull('SESSION_START', { netlist: xml });
		await h.tick();
		assert.equal(h.readings.phase, 'running');
		await h.tick();
		const pick = async (...refs) => {
			h.selected = refs.map(ref => String(devices.findIndex(d => d.ref === ref)));
			await h.mouse();
			await h.tick();
		};
		await pick('SW1', 'SW2');
		assert.equal(frames.length, 1);
		await pick('SW1');
		await h.control('snapshot');
		assert.equal(h.readings.switches.find(p => p.ref === 'SW1').closed, false);
		await contact(h, true);
		await contact(h, true);
		assert.ok(Number(frames.at(-1)['Led-20'][0][1]) > 0, h.messages.join(' / '));
		await h.api().trace();
		assert.equal(h.readings.leds.find(p => p.ref === 'LED1').ma.toFixed(3), '3.514');
		assert.equal(h.readings.switches.find(p => p.ref === 'SW1').closed, true);
		assert.equal(h.readings.phase, 'running');
		assert.equal(h.readings.file, '灯控示例');
		assert.ok(h.readings.pins.find(p => p.io === 4).high);
		await contact(h, false);
		assert.equal(frames.at(-1)['Led-20'][0][1], '0');
		await h.pull('SESSION_PAUSE', {});
		const at = h.readings.us;
		await h.tick();
		await h.control('snapshot');
		assert.equal(h.readings.us, at);
		assert.equal(h.readings.phase, 'paused');
		await h.api().runLocal();
		await h.control('snapshot');
		assert.equal(h.readings.file, '灯控示例');
		await h.pull('SESSION_RESUME', {});
		await h.tick();
		await h.control('snapshot');
		assert.equal(h.readings.phase, 'running');
		assert.ok(h.readings.us > at);
		h.pull('SESSION_STOP', {});
		await idle('armed');
		await h.api().runLocal();
		await idle('armed');
		assert.equal(h.readings.file, 'test.bin');
		h.pull('SESSION_START', { netlist: xml });
		await h.tick();
		await h.control('snapshot');
		assert.equal(h.readings.phase, 'running');
		assert.ok(h.readings.us > 0);
		await h.api().stop();
		assert.equal(writes(), initial);
		assert.equal(h.window, undefined);
		assert.equal(listeners.size, 0);
	});
}

test('固件浮窗使用私有总线，导入、卸载、日志切换和窗口重开不重置会话', async () => {
	const html = await zip.file('iframe/firmware.html').async('string');
	assert.doesNotMatch(html, /aria-controls="serial"|id="serial"/);
	assert.match(html, /aria-controls="firmware"/);
	assert.match(html, /id="logSource"/);
	assert.match(html, /prelude-telemetry-v1/);
	assert.doesNotMatch(html, /innerHTML|https?:/);
	const { h } = await paired(temperaturePage());
	h.local = null;
	await bindImage(h);
	await h.control('snapshot');
	assert.equal(h.readings.phase, 'empty');
	h.local = demo;
	await bindImage(h);
	await h.control('snapshot');
	assert.equal(h.readings.file, 'test.bin');
	assert.ok(!('bytes' in h.readings));
	if (fork) {
		assert.ok(!h.windows.has('preludeClock'));
	}
	else if (h.readings.standalone) {
		const bar = h.windows.get('preludeClock');
		assert.equal(bar.path, '/iframe/clock.html');
		assert.ok(!bar.props.grayscaleMask && bar.props.y < 100);
		assert.ok(zip.file(bar.path.slice(1)));
		await h.sdk.sys_IFrame.closeIFrame(bar.id);
		await h.api().clock();
		assert.equal(h.window.id, bar.id);
	}
	await h.sdk.sys_IFrame.closeIFrame('preludeFirmware');
	await h.api().trace();
	assert.equal(h.window.id, 'preludeFirmware');
	await bindImage(h, 'unload');
	assert.equal(h.readings.phase, 'empty');
	await h.api().stop();
});

function temperaturePage() {
	const page = fixture();
	const chip = page.parts[0];
	const component = page.components[chip.uid];
	for (const pad of Object.values(component.pinInfoMap)) {
		pad.net = ({ 1: '3V3', 2: '3V3', 4: 'SDA', 5: 'SCL', 9: 'GND', 19: 'GND' })[pad.number] || '';
	}
	const def = JSON.parse(readFileSync('../sensor-sdk/examples/sht31.binding.json'));
	const pins = def.pins.map(({ number, label }, i) => [number, label, i * 10, 50]);
	const sensor = { uid: 'instance-U2', pos: ['U2', 350, 50, pins] };
	page.components[sensor.uid] = {
		props: { 'Designator': 'U2', 'Manufacturer Part': def.match.mpn, 'Supplier Part': def.match.lcsc, 'FootprintName': def.match.footprint },
		pinInfoMap: Object.fromEntries(pins.map(([number, name]) => [number, { number, name, net: ({ 1: 'SDA', 2: 'GND', 4: 'SCL', 5: '3V3', 8: 'GND' })[number] || '' }])),
	};
	page.parts = [chip, sensor, ...page.parts.filter(p => ['R1', 'R2'].includes(p.pos[0]))];
	page.components = Object.fromEntries(page.parts.map(p => [p.uid, page.components[p.uid]]));
	for (const [ref, name] of [['R1', 'SDA'], ['R2', 'SCL']]) {
		pin(page, ref, 1).net = '3V3';
		pin(page, ref, 2).net = name;
		page.components[`instance-${ref}`].props.Value = '10k';
	}
	// Distinct coordinates for every terminal. Rails have a free end.
	for (const p of page.parts) {
		const c = page.components[p.uid];
		c.props.Device = `device-${p.uid}`;
		c.props.Symbol = `symbol-${p.uid}`;
	}
	const position = (ref, n) => page.parts.find(p => p.pos[0] === ref).pos[3].find(p => p[0] === String(n));
	const locate = (ref, n, x, y) => {
		const p = position(ref, n);
		p[2] = x;
		p[3] = y;
	};
	locate('U9', 4, 100, 110);
	locate('U9', 5, 100, 150);
	locate('U2', 1, 320, 110);
	locate('U2', 4, 320, 150);
	for (const [ref, y] of [['R1', 110], ['R2', 150]]) {
		const r = page.parts.find(p => p.pos[0] === ref);
		r.pos[1] = 200;
		r.pos[2] = y - 10;
		locate(ref, 1, 200, y - 20);
		locate(ref, 2, 200, y);
	}
	page.wires = [110, 150].map((y, i) => [[100, y, 200, y, 200, y, 320, y], i ? 'SCL' : 'SDA']);
	for (const { uid, pos: [,,,pads] } of page.parts) {
		for (const [n,,x, y] of pads) {
			const net = page.components[uid].pinInfoMap[n].net;
			if (['3V3', 'GND'].includes(net))
				page.wires.push([[x, y, x, y - 5], net]);
		}
	}
	return page;
}

// The ordinary build follows host events. The bundled solver has a
// different, exclusive transport and is exercised separately below.
const hostTest = fork ? test.skip : test;
const drive = (h, action) => h.control({ type: 'transport', uid: h.readings.mcuUid, slot: 0, action });
hostTest('注册表 · 选中 U2 不改输入，手动调温湿度，停止清零，无 LED 也可启动', async () => {
	const { h, parts, writes } = await paired(temperaturePage());
	const before = writes();
	await h.control('sensorDemo');
	await h.control('snapshot');
	assert.equal(h.readings.us, 0);
	h.pull('SESSION_START', { netlist: '<circuit/>' });
	await h.tick();
	await h.control('snapshot');
	assert.ok(h.readings.us > 0);
	h.pull('SESSION_PAUSE', {});
	await h.tick();
	assert.equal(h.readings.phase, 'paused');
	const pick = async (ref) => {
		h.selected = [Array.from(parts.values()).find(p => p.Designator === ref).PrimitiveId];
		await h.mouse();
	};
	const waitFor = async (expected) => {
		const reads = h.readings.sensor.reads;
		for (let n = 0; n < 100; n++) {
			await h.api().step();
			await h.control('snapshot');
			if (h.readings.uart.includes(`SENSOR: t=${expected}`) && h.readings.sensor.reads > reads)
				return;
		}
		assert.fail(`${h.messages.at(-1)} ${h.readings.uart.slice(-120)}`);
	};
	await waitFor('22.50');
	assert.ok(h.readings.firmwareLog.lines.some(line => /^I \(0\) boot: ESP-IDF/.test(line)));
	assert.ok(h.readings.firmwareLog.lines.some(line => /main_task: Calling app_main/.test(line)));
	assert.ok(!h.readings.firmwareLog.lines.some(line => /SENSOR:|选中/.test(line)));
	await pick('U2');
	assert.equal(h.readings.selected, h.readings.mcuUid);
	await pick('U2');
	assert.equal(h.readings.selected, 'instance-U2');
	assert.equal(h.readings.sensor.inputs[0].value, 22.5);
	assert.match(h.readings.bus.join(' '), /I²C 0x44.*ACK/);
	assert.match(h.readings.log.join(' '), /U2.1 SDA.*U9.4 IO5/);
	const input = (name, value) => h.control({ type: 'input', uid: 'instance-U2', name, value });
	await input('temperature', 30.5);
	await waitFor('30.50');
	await input('temperature', 22.5);
	await waitFor('22.50');
	await input('temperature', 26.5);
	await input('humidity', 65);
	await waitFor('26.50 rh=65.00');
	assert.equal(writes(), before);
	h.pull('SESSION_STOP', {});
	await h.tick();
	await h.control('snapshot');
	assert.equal(h.readings.us, 0);
	assert.equal(h.readings.sensor.reads, 0);
	assert.match(h.readings.previous.uart, /rh=65.00/);
	assert.ok(h.readings.previous.bus.length);
	assert.ok(h.readings.previous.firmwareLog.lines.some(line => /boot: ESP-IDF/.test(line)));
	assert.match(h.readings.log[0], /停止/);
	const files = [];
	h.sdk.sys_FileSystem.saveFile = async (blob, name) => files.push({ name, content: await blob.text() });
	const startedAt = h.readings.startedAt;
	await h.control({ type: 'export', format: 'jsonl', startedAt: 'stale' });
	assert.equal(files.length, 0);
	await h.control({ type: 'export', format: 'jsonl', startedAt });
	await h.control({ type: 'export', format: 'txt', startedAt });
	const [meta, ...rows] = files[0].content.trim().split('\n').map(line => JSON.parse(line));
	assert.equal(meta.schema, 'eda-cosim.log.v1');
	assert.equal(meta.stopped, true);
	assert.equal(meta.connections.buses[0].lines.find(l => l.role === 'SDA').io, 5);
	assert.equal(meta.connections.pins.find(p => p.io === 5).pad, '4');
	assert.ok(rows.some(row => row.type === 'esp_log' && row.level === 'I' && row.tag === 'main_task'));
	assert.ok(rows.some(row => row.type === 'bus' && row.address === 68 && row.ack && row.responseHex));
	assert.equal(rows.at(-1).text, h.readings.previous.uart);
	assert.match(files[1].content, /main_task: Calling app_main/);
	assert.doesNotMatch(files[1].content, /选中|SENSOR:/);
	await h.api().stop();
});

test('仿真页断线、错网与替换器件都不能启动', async () => {
	for (const mutate of [
		({ wires }) => wires.delete('wire0'),
		({ wires }) => { wires.get('wire1').getState_Net = () => 'wrong'; },
		({ parts }) => { Array.from(parts.values()).find(p => p.Designator === 'U2').Symbol = { uuid: 'other' }; },
	]) {
		const context = await paired(temperaturePage());
		const { h } = context;
		await bindImage(h, 'demo');
		mutate(context);
		if (!compat) await h.api().startPrelude();
		else await h.pull('SESSION_START', { netlist: '<circuit/>' });
		if (fork) {
			await h.control('snapshot');
			assert.ok(!h.readings.coupled && h.readings.phase !== 'running');
			await h.api().stop();
		}
		else {
			assert.ok(!h.control && !h.tick);
		}
		assert.match(h.messages.find(m => /接线|导线集合|身份/.test(m)), /接线|导线集合|身份/);
	}
});

test('SHT31 的地址、外部上拉、GPIO 和供电都由网表确定', async () => {
	const { convert } = await import('../../src/board.ts');
	const { solve } = await import('../../src/circuit.ts');
	const page = temperaturePage();
	const config = () => solve(convert(symbols(page), page.components, []), new Set(), 0, 0).wiring;
	assert.deepEqual(config(), { pins: { SDA: 5, SCL: 6 }, addr: 68 });
	pin(page, 'U9', 4).net = '';
	assert.throws(config, /唯一 GPIO/);
	pin(page, 'U9', 6).net = 'SDA';
	assert.equal(config().pins.SDA, 7);
	pin(page, 'R1', 1).net = '';
	assert.throws(config, /上拉/);
	pin(page, 'R1', 1).net = '3V3';
	pin(page, 'U2', 2).net = '3V3';
	assert.equal(config().addr, 69);
	pin(page, 'U2', 2).net = '';
	assert.throws(config, /ADDR/);
	pin(page, 'U2', 2).net = 'GND';
	pin(page, 'U2', 5).net = 'GND';
	assert.throws(config, /VDD/);
});

test('固件校验失败后保留当前图页并允许重新绑定', async () => {
	const { h } = await paired(temperaturePage());
	h.local = Uint8Array.from(demo);
	h.local[12] = 9;
	await bindImage(h);
	assert.match(h.messages.at(-1), /不匹配/);
	await h.control('snapshot');
	assert.equal(h.readings.phase, 'empty');
	await bindImage(h, 'demo');
	await h.control('snapshot');
	assert.equal(h.readings.phase, 'armed');
	await h.api().stop();
});

if (process.env.COSIM_SHT_PAGE && process.env.COSIM_SHT_TARGET) {
	test('真实原图及独立仿真页回读，不能用同名网络代替物理连接', async () => {
		const { convert } = await import('../../src/board.ts');
		const { coordinate } = await import('../../src/coordinator.ts');
		const { plan } = await import('../../src/devices.ts');
		const { solve } = await import('../../src/circuit.ts');
		const s = JSON.parse(readFileSync(process.env.COSIM_SHT_PAGE)).value;
		const t = JSON.parse(readFileSync(process.env.COSIM_SHT_TARGET)).value;
		const b = convert(s.parts.map(({ uid, pos: [ref, x, y, pins, rotation, mirror] }) => ({ uid, id: uid, ref, x, y, rotation, mirror, pins: pins.map(([number,,x, y]) => ({ number, x, y })) })), s.components, s.wires.map(([line, net]) => ({ line, net })));
		const actual = t.items.map(a => ({ ...a, device: a.component.uuid, symbol: a.symbol.uuid }));
		const rebuild = () => coordinate(b, plan(b).devices, actual, t.wires);
		assert.deepEqual(solve(rebuild(), new Set(), 0, 0).wiring, { pins: { SDA: 5, SCL: 6 }, addr: 68 });
		const wire = t.wires.find(w => w.net === 'SDA');
		wire.line = wire.line.slice(0, 4);
		assert.throws(rebuild, /链路/);
	});
}

if (!fork && process.env.COSIM_PAGE && zip.file('dist/sim.wasm')) {
	test('图上联算只在官方暂停后显式启动，以真实 Checked 驱动求解，仅转发同一步灯体帧', async () => {
		const { h, board, writes, frames, devices } = await paired(snapshot());
		const before = writes();
		const netlist = switches(board) + board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${20 + i}"/>`).join('');
		await h.api().runLocal();
		await h.pull('SESSION_START', { netlist });
		await drive(h, 'play');
		await h.tick();
		assert.equal(h.readings.phase, 'armed');
		assert.equal(frames.length, 0);
		await h.pull('SESSION_PAUSE', {});
		assert.ok(h.readings.hostPaused);
		assert.equal(h.readings.phase, 'armed');
		await drive(h, 'play');
		await h.tick();
		await drive(h, 'pause');
		assert.equal(h.readings.phase, 'paused', h.messages.join(' / '));
		const sw = () => h.readings.switches.find(s => s.ref === 'SW1').closed;
		const lit = () => Object.entries(frames.at(-1)).filter(([, values]) => Number(values[0][1]) > 0).map(([id]) => id);
		assert.deepEqual(lit(), []);
		h.selected = [String(devices.findIndex(d => d.ref === 'SW1'))];
		await h.mouse();
		await h.control('snapshot');
		assert.equal(sw(), false);
		const count = frames.length;
		await contact(h, true);
		await h.mouse();
		await contact(h, true);
		await h.control('snapshot');
		assert.equal(sw(), true);
		assert.equal(frames.length, count);
		await drive(h, 'resume');
		await h.tick();
		await drive(h, 'pause');
		assert.deepEqual(lit(), ['Led-20']);
		assert.ok(h.readings.leds[0].ma > 4);
		assert.ok(h.readings.pins.find(p => p.io === 0).volts > 3.2);
		const sample = frames.at(-1)['Led-20'][0];
		assert.ok(Math.abs(sample[0] / 1e6 - h.readings.us + 10) < 0.01);
		await h.api().step();
		assert.equal(frames.at(-1)['Led-20'][0][0] - sample[0], 10000000);
		assert.deepEqual(lit(), ['Led-20']);
		await contact(h, false);
		await drive(h, 'resume');
		await h.tick();
		await drive(h, 'pause');
		assert.deepEqual(lit(), []);
		assert.ok(frames.every(f => Object.keys(f).join() === 'Led-20,Led-21,Led-22,Led-23'));
		const n = frames.length;
		await h.pull('SESSION_RESUME', {});
		await h.tick();
		assert.equal(h.readings.phase, 'armed');
		assert.equal(h.readings.hostPaused, false);
		await h.pull('SESSION_STOP', {});
		assert.equal(frames.length, n);
		await h.pull('SESSION_START', { netlist });
		await contact(h, true);
		await h.pull('SESSION_PAUSE', {});
		await drive(h, 'play');
		await h.tick();
		assert.deepEqual(lit(), ['Led-20']);
		await h.pull('SESSION_STOP', {});
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('图上联算用启动时的触片值，更新通道 ID，固件决定输出，异常映射禁止接管', async () => {
		const { h, board, frames } = await paired(snapshot());
		await h.api().runLocal();
		const lights = board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${70 + i}"/>`).join('');
		const begin = async (netlist) => {
			await h.pull('SESSION_START', { netlist });
			await h.pull('SESSION_PAUSE', {});
			await drive(h, 'play');
			await h.tick();
			await h.control('snapshot');
		};
		await begin(switches(board) + lights.replace('Led-71', 'Led-70'));
		assert.equal(h.readings.phase, 'armed');
		assert.equal(frames.length, 0);
		await h.pull('SESSION_STOP', {});
		await begin(switches(board).replace('false', 'true') + lights);
		assert.equal(h.readings.switches[0].closed, true);
		assert.ok(Number(frames.at(-1)['Led-70'][0][1]) > 0);
		await h.pull('SESSION_STOP', {});
		if (process.env.COSIM_SECOND_BIN) {
			h.local = readFileSync(process.env.COSIM_SECOND_BIN);
			await h.api().runLocal();
			await begin(switches(board) + lights);
			await contact(h, true);
			await h.tick();
			assert.equal(frames.at(-1)['Led-70'][0][1], '0');
			assert.ok(Number(frames.at(-1)['Led-72'][0][1]) > 0);
			await h.pull('SESSION_STOP', {});
		}
		await h.api().stop();
	});

	test('独立灯控只接受所属开关的真实位号，忽略同名文本、无关属性和多选', async () => {
		const { h, writes, frames, devices } = await paired(snapshot());
		const before = writes();
		const id = String(devices.findIndex(d => d.ref === 'SW1'));
		const labels = {
			sw: wrap({ ParentPrimitiveId: id, Key: 'Designator', Value: 'SW1' }),
			text: wrap({ ParentPrimitiveId: 'other', Key: 'Designator', Value: 'SW1' }),
			stale: wrap({ ParentPrimitiveId: id, Key: 'Designator', Value: 'SW2' }),
			value: wrap({ ParentPrimitiveId: id, Key: 'Value', Value: 'SW1' }),
		};
		h.sdk.sch_PrimitiveAttribute = { get: async key => labels[key] };
		await h.api().runLocal();
		await drive(h, 'play');
		for (const [ids, closed] of [[['text'], false], [['stale'], false], [['value'], false], [['sw', id], false], [['sw'], true], [['wire'], true], [['sw'], false]]) {
			h.selected = ids;
			await h.mouse();
			await h.tick();
			await h.control('snapshot');
			assert.equal(h.readings.switches.find(s => s.ref === 'SW1').closed, closed);
			assert.equal(h.readings.leds.find(s => s.ref === 'LED1').lit, closed);
		}
		assert.equal(writes(), before);
		assert.equal(frames.length, 0);
		await h.api().stop();
	});

	test('独立灯控按图上开关切换真实求解触点，LED 支路电流随原固件与对照固件变化', async () => {
		const { h, writes, frames, devices } = await paired(snapshot());
		const initial = writes();
		const click = async (name) => {
			h.selected = [String(devices.findIndex(d => d.ref === name))];
			await h.mouse();
		};
		for (const [ref, other] of [['LED1', false], ['LED3', true]]) {
			if (other && !process.env.COSIM_SECOND_BIN)
				break;
			if (other)
				h.local = readFileSync(process.env.COSIM_SECOND_BIN);
			await h.api().runLocal();
			await drive(h, 'play');
			assert.ok(h.control, h.messages.join(' / '));
			await h.tick();
			assert.ok(h.control, h.messages.join(' / '));
			await drive(h, 'pause');
			assert.equal(h.readings.phase, 'paused');
			// The second image latches IO6 after reading IO5 once. It does not poll SW1.
			assert.deepEqual(h.readings.leds.filter(l => l.lit).map(l => l.ref), other ? ['LED3'] : []);
			const start = h.readings.us;
			await click('SW1');
			assert.equal(h.readings.us, start);
			await drive(h, 'resume');
			await h.tick();
			assert.ok(h.control, h.messages.join(' / '));
			await drive(h, 'pause');
			const lamp = h.readings.leds.find(p => p.ref === ref);
			const pad = h.readings.pins.find(p => p.io === (other ? 6 : 4));
			assert.ok(lamp.lit && lamp.ma > 0 && lamp.ma < 1000 * 3.3 / (330 + 30));
			assert.ok(Math.abs(lamp.ma - pad.ma) < 0.001, JSON.stringify({ lamp, pad }));
			assert.ok(Math.abs((3.3 - pad.volts) / 30 * 1000 - lamp.ma) < 0.001);
			assert.ok(h.readings.pins.find(p => p.io === 0).volts > 3.2);
			assert.equal(h.readings.leds.filter(p => p.lit).length, 1);
			if (other)
				assert.match(h.readings.uart, /^H/);
			await click('SW1');
			await drive(h, 'resume');
			await h.tick();
			await drive(h, 'pause');
			// The second image latches IO6 after reading IO5 once. It does not poll SW1.
			assert.deepEqual(h.readings.leds.filter(l => l.lit).map(l => l.ref), other ? ['LED3'] : []);
			await drive(h, 'stop');
		}
		assert.equal(writes(), initial);
		assert.equal(frames.length, 0);
		await h.api().stop();
	});
}

if (process.env.COSIM_PAGE && process.env.COSIM_SECOND_BIN && !fork) {
	test('独立图页加载另一套灯控固件并恢复原镜像', async () => {
		const { h, board, devices } = await paired(snapshot());
		h.local = readFileSync(process.env.COSIM_SECOND_BIN);
		await h.api().runLocal();
		const netlist = switches(board) + board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${20 + i}"/>`).join('');
		h.pull('SESSION_START', { netlist });
		h.pull('SESSION_PAUSE', {});
		await h.tick();
		h.selected = [String(devices.findIndex(d => d.ref === 'SW1'))];
		await h.mouse();
		await contact(h, true);
		await h.api().step();
		await h.api().step();
		await h.control('snapshot');
		assert.ok(h.readings.leds.find(p => p.ref === 'LED3').lit);
		assert.match(h.readings.uart, /^H/);
		await h.pull('SESSION_STOP', {});
		await h.api().runDemo();
		await h.control('snapshot');
		assert.equal(h.readings.phase, 'armed');
		await h.api().stop();
	});
}

if (process.env.COSIM_IDF_BIN) {
	test('会话层上拉 GPIO9，合并固件按下和释放均有真实串口输出', async () => {
		const { default: init, WasmEmulator } = await import('../../../lab/spice-mcu/emu/esp_emu.js');
		const { Simulation } = await import('../../src/session.ts');
		const { convert } = await import('../../src/board.ts');
		const page = fixture();
		pin(page, 'U9', 18).net = '';
		pin(page, 'U9', 8).net = 'key';
		pin(page, 'R9', 1).net = '3V3';
		pin(page, 'K1', 1).net = 'GND';
		await init({ module_or_path: await zip.file('dist/cpu.wasm').async('uint8array') });
		const cpu = new WasmEmulator('esp32c3');
		try {
			const session = new Simulation(convert(symbols(page), page.components, []), cpu, readFileSync(process.env.COSIM_IDF_BIN));
			for (const message of ['BUTTON: ready level=1', 'BUTTON: pressed', 'BUTTON: released']) {
				if (!message.includes('ready'))
					session.toggle('instance-K1');
				for (let i = 0; i < 80; i++)session.advance();
				assert.ok(session.uart.includes(message));
				assert.ok(session.console.lines.some(line => /boot: ESP-IDF/.test(line)));
			}
		}
		finally { cpu.free(); }
	});
}

test('不读取传感器的固件不会生成 I²C 读数或默认设置', async () => {
	const { h } = await paired(temperaturePage());
	await bindImage(h);
	if (!compat) {
		await h.api().startPrelude();
		await h.api().pausePrelude();
	}
	else {
		await h.pull('SESSION_START', { netlist: '<circuit/>' });
		h.pull('SESSION_PAUSE', {});
	}
	await h.tick();
	await h.api().step();
	await h.control('snapshot');
	assert.equal(h.readings.file, 'test.bin');
	assert.equal(h.readings.sensor.reads, 0);
	assert.deepEqual(h.readings.bus, []);
	assert.equal(h.readings.selected, h.readings.mcuUid);
	assert.ok(!('reported' in h.readings.sensor));
	assert.doesNotMatch(bundle, /SENSOR: t=/);
	await h.api().stop();
});

hostTest('按真实图元实例连点，两次选中不同器件不会打开面板，改位号后温度仍送入相应模型', async () => {
	const page = temperaturePage();
	for (const [uid, ref] of [['instance-U9', 'U2'], ['instance-U2', 'U17']]) {
		page.parts.find(p => p.uid === uid).pos[0] = ref;
		page.components[uid].props.Designator = ref;
	}
	const { h, parts } = await paired(page);
	await h.sdk.sys_IFrame.closeIFrame();
	const click = async (ref) => {
		h.selected = [Array.from(parts.values()).find(p => p.Designator === ref).PrimitiveId];
		await h.mouse();
	};
	await click('U2');
	await click('U17');
	assert.equal(h.window, undefined);
	await click('U17');
	assert.ok(h.window);
	assert.equal(h.readings.selected, 'instance-U2');
	assert.equal(h.readings.sensor.ref, 'U17');
	await h.control({ type: 'input', uid: 'instance-U2', name: 'temperature', value: 32.5 });
	await click('U2');
	await click('U2');
	assert.equal(h.readings.selected, 'instance-U9');
	await h.control({ type: 'input', uid: 'instance-U2', name: 'temperature', value: 45.5 });
	assert.equal(h.readings.sensor.inputs[0].value, 32.5);
	assert.equal(h.windows.size, 2);
	assert.deepEqual(h.readings.panels, ['instance-U9', 'instance-U2']);
	await h.control({ type: 'input', slot: 1, uid: 'instance-U2', name: 'temperature', value: 30.5 });
	assert.equal(h.readings.sensor.inputs[0].value, 30.5);
	await h.control({ type: 'input', slot: 1, uid: 'instance-U2', name: 'temperature', value: 32.5 });
	await h.control('sensorDemo');
	h.pull('SESSION_START', { netlist: '<circuit/>' });
	h.pull('SESSION_PAUSE', {});
	await h.tick();
	for (let n = 0; n < 80 && !h.readings.uart.includes('t=32.50'); n++) {
		await h.api().step();
		await h.control('snapshot');
	}
	assert.match(h.readings.uart, /t=32\.50/);
	assert.equal(h.readings.scope.frames.length, 0);
	assert.equal(h.readings.scope.edges.length, 0);
	await h.api().stop();
});

if (process.env.COSIM_SECOND_BIN) {
	hostTest('GPIO 直接驱动可以捕获真实电平事件，不能由此生成 I²C 数据', async () => {
		const { h } = await paired(temperaturePage());
		await h.api().analyzer();
		await h.control({ type: 'probe', slot: 1, channel: 'A', io: 6 });
		assert.equal(h.readings.taps.length, 1, h.messages.join(' / '));
		h.local = readFileSync(process.env.COSIM_SECOND_BIN);
		await h.api().runLocal();
		h.pull('SESSION_START', { netlist: '<circuit/>' });
		h.pull('SESSION_PAUSE', {});
		await h.tick();
		await h.control('snapshot');
		assert.deepEqual(h.readings.scope.edges.filter(e => e.pin === 6).map(e => e.level), [false, true]);
		assert.equal(h.readings.scope.frames.length, 0);
		await h.api().stop();
	});
}

hostTest('定时随机只随仿真时钟变化，同种子复现，环境输入独立于总线与串口', async () => {
	const { h } = await paired(temperaturePage());
	const uid = 'instance-U2';
	await h.control({ type: 'select', uid });
	const config = { seed: 37, periodMs: 500, ranges: [{ name: 'temperature', min: 21, max: 24 }, { name: 'humidity', min: 35, max: 55 }] };
	await h.control({ type: 'variation', uid, config: { ...config, periodMs: 0 } });
	await h.control('snapshot');
	assert.equal(h.readings.variation, undefined);
	await h.control({ type: 'variation', uid, config });
	await h.control('sensorDemo');
	await h.control('snapshot');
	assert.equal(h.readings.us, 0);
	assert.equal(h.readings.sensor.inputs[0].value, 22.5);
	const sample = async () => {
		h.pull('SESSION_START', { netlist: '<circuit/>' });
		h.pull('SESSION_PAUSE', {});
		await h.tick();
		assert.equal(h.readings.phase, 'paused');
		for (let i = 0; i < 200; i++) {
			await h.control('snapshot');
			if (h.readings.us > 2200000)
				break;
			await h.api().step();
		}
		const before = JSON.stringify(h.readings.sensor.inputs);
		await h.tick();
		await h.control('snapshot');
		assert.equal(JSON.stringify(h.readings.sensor.inputs), before);
		h.pull('SESSION_STOP', {});
		await h.tick();
		await h.control('snapshot');
		let content;
		h.sdk.sys_FileSystem.saveFile = async (blob) => {
			content = await blob.text();
		};
		await h.control({ type: 'export', format: 'jsonl', startedAt: h.readings.startedAt });
		const rows = content.trim().split('\n').map(line => JSON.parse(line));
		const series = rows.filter(r => r.type === 'model_input');
		assert.equal(series[0].config.seed, 37);
		assert.ok(series.length >= 5);
		assert.ok(series.every(r => r.ref === 'U2' && r.values.temperature >= 21 && r.values.temperature <= 24 && r.values.humidity >= 35 && r.values.humidity <= 55));
		assert.ok(series.some(r => r.values.temperature !== 22.5));
		assert.ok(series.some(r => r.values.temperature !== 22.5 && rows.at(-1).text.includes(`t=${r.values.temperature.toFixed(2)}`)));
		return series.slice(0, 5).map(r => r.values);
	};
	assert.deepEqual(await sample(), await sample());
	await h.control({ type: 'variation', uid, config: null });
	assert.equal(h.readings.variation, undefined);
	await h.api().stop();
});

hostTest('独立逻辑分析仪须接入两条真实网络，开机后禁止改接，停机可移除', async () => {
	const { h, parts } = await paired(temperaturePage());
	const count = parts.size;
	h.sdk.sch_Event.isEventListenerAlreadyExist = () => false;
	await h.api().analyzer();
	assert.equal(h.window.path, '/dist/panel-1.html');
	const tap = (channel, io) => h.control({ type: 'probe', slot: 1, channel, io });
	await tap('A', 5);
	await tap('B', 5);
	assert.equal(h.readings.taps.length, 1, h.messages.join(' / '));
	await tap('B', 6);
	assert.equal(parts.size, count);
	assert.equal(h.readings.taps.length, 2);
	assert.notEqual(h.readings.taps[0].net, h.readings.taps[1].net);
	await h.control('sensorDemo');
	await h.pull('SESSION_START', { netlist: '<circuit/>' });
	await tap('B', null);
	assert.equal(parts.size, count);
	assert.equal(h.readings.taps.length, 2);
	await h.pull('SESSION_PAUSE', {});
	for (let i = 0; i < 80 && !h.readings.scope.frames.length; i++) {
		await h.api().step();
		await h.control('snapshot');
	}
	assert.ok(h.readings.scope.frames.length > 0);
	assert.equal(h.readings.scope.edges.length, 0);
	await h.pull('SESSION_STOP', {});
	await tap('B', null);
	await tap('A', null);
	assert.equal(parts.size, count);
	assert.equal(h.readings.taps.length, 0);
	await h.api().stop();
});

hostTest('调电源和电阻改变实际引脚带载读数，非法输入保留原值，不写图纸', async () => {
	const { h, writes, parts } = await paired(temperaturePage());
	const initial = writes();
	h.local = demo;
	await h.api().runLocal();
	const id = Array.from(parts.values()).find(p => p.Designator === 'R1').PrimitiveId;
	for (let i = 0; i < 2; i++) {
		h.selected = [id];
		await h.mouse();
	}
	const uid = h.readings.panels[1];
	const source = value => h.control({ type: 'electrical', slot: 0, uid: h.readings.mcuUid, value });
	const load = value => h.control({ type: 'electrical', slot: 1, uid, value });
	await source(3.1);
	await h.pull('SESSION_START', { netlist: '<circuit/>' });
	await h.pull('SESSION_PAUSE', {});
	const current = () => h.readings.loads.find(l => l.uid === uid);
	assert.equal(h.readings.vdd, 3.1);
	for (let n = 0; n < 8 && Math.abs(current().ma) < 0.2; n++) {
		await h.api().step();
		await h.control('snapshot');
	}
	const t = h.readings.us;
	const first = current();
	assert.ok(Math.abs(first.ma) > 0.2, JSON.stringify(h.readings.pins));
	await load(2200);
	assert.equal(current().r, 2200);
	assert.ok(Math.abs(current().ma) > Math.abs(first.ma));
	assert.equal(h.readings.us, t);
	await source(4.5);
	await load(0);
	assert.equal(h.readings.vdd, 3.1);
	assert.equal(current().r, 2200);
	assert.equal(writes(), initial);
	await h.api().stop();
});

if (!fork && zip.file('dist/sim.wasm')) {
	test('独立图页 · 仅供电时也能启动固件、暂停和单步，不补负载或引脚', async (t) => {
		const { h, writes } = await paired(powerOnlyPage());
		t.after(() => h.api().stop());
		const before = writes();
		await h.api().runLocal();
		await drive(h, 'play');
		assert.ok(h.readings.coupled, h.messages.join(' / '));
		await h.tick();
		await drive(h, 'pause');
		assert.equal(h.readings.phase, 'paused', h.messages.join(' / '));
		assert.ok(h.readings.us > 0);
		assert.equal(h.readings.pins.length, 0);
		assert.equal(h.readings.loads.length, 0);
		assert.equal(h.readings.leds.length, 0);
		const at = h.readings.us;
		await h.api().step();
		assert.equal(h.readings.us, at + 10);
		assert.equal(writes(), before);
	});

	test('独立图页共线 · 分压器保留过渡区电压，改阻后读取有效电平', async (t) => {
		const { h } = await paired(dividerPage());
		t.after(() => h.api().stop());
		await h.api().runLocal();
		await drive(h, 'play');
		assert.ok(h.readings.coupled, h.messages.join(' / '));
		await h.tick();
		assert.ok(h.control, h.messages.join(' / '));
		await drive(h, 'pause');
		const input = () => h.readings.pins.find(p => p.io === 8);
		assert.ok(Math.abs(input().volts - 1.65) < 0.001);
		assert.equal(input().high, null);
		const uid = h.readings.loads.find(r => r.ref === 'R2').uid;
		await h.control({ type: 'select', uid });
		await h.control({ type: 'electrical', uid, value: 1000 });
		await drive(h, 'resume');
		await h.tick();
		await drive(h, 'pause');
		assert.ok(Math.abs(input().volts - 3.3 * 1000 / 1330) < 0.001);
		assert.equal(input().high, true);
	});

	for (const loaded of [false, true]) {
		const name = loaded ? '并联上拉、反向串联电阻、低有效灯与独立电源灯' : '无电阻直连输出与输入';
		test(`独立图页共线 · ${name}`, async (t) => {
			const { h, parts, frames, writes } = await paired(sharedOutputPage(loaded));
			t.after(() => h.api().stop());
			const before = writes();
			await h.api().runLocal();
			await drive(h, 'play');
			assert.ok(h.readings.coupled, h.messages.join(' / '));
			const sample = async () => {
				await h.tick();
				assert.ok(h.control, h.messages.join(' / '));
				await drive(h, 'pause');
				assert.equal(h.readings.phase, 'paused', h.messages.join(' / '));
				const pin = io => h.readings.pins.find(p => p.io === io);
				assert.equal(pin(8).drive, null);
				assert.ok(Number.isFinite(pin(8).ma) && Math.abs(pin(8).ma) < 0.001);
				assert.ok(Number.isFinite(pin(4).volts) && Number.isFinite(pin(8).volts));
				assert.ok(Math.abs(pin(4).volts - pin(8).volts) < 0.001);
				return pin(4);
			};
			const pad = await sample();
			assert.equal(pad.drive, 0);
			assert.equal(pad.high, false);
			if (loaded) {
				const load = ref => h.readings.loads.find(p => p.ref === ref);
				const lamp = ref => h.readings.leds.find(p => p.ref === ref);
				const power = lamp('LED4').ma;
				const ma = lamp('LED1').ma;
				assert.ok(power > 1 && ma > 0.5 && load('R1').ma > 8);
				assert.ok(Math.abs(load('R2').ma + ma) < 0.001);
				assert.ok(Math.abs(load('R3').ma - ma) < 0.001);
				assert.ok(Math.abs(-pad.ma - load('R1').ma - ma) < 0.001);
				assert.ok(Math.abs(load('R1').drop + pad.volts - 3.3) < 0.001);
				const at = h.readings.us;
				assert.deepEqual(h.readings.branches, []);
				await h.control({ type: 'watch', slot: 0, uid: h.readings.mcuUid, targets: [lamp('LED1').uid] });
				assert.deepEqual(h.readings.branches.map(b => b.ref), ['LED1']);
				const led = h.readings.branches[0];
				assert.equal(led.ma, ma);
				assert.ok(Math.abs(led.drop - load('R2').drop + load('R3').drop + pad.volts - 3.3) < 0.001);
				// Neither end of R2 touches a GPIO. Adjust its own instance in place.
				const uid = load('R2').uid;
				await h.control({ type: 'select', uid });
				await h.control({ type: 'electrical', uid, value: 1000 });
				assert.equal(h.readings.us, at);
				await drive(h, 'resume');
				const changed = await sample();
				assert.equal(load('R2').r, 1000);
				assert.ok(lamp('LED1').ma > 0 && lamp('LED1').ma < ma);
				assert.ok(Math.abs(-changed.ma - load('R1').ma - lamp('LED1').ma) < 0.001);
				h.selected = [Array.from(parts.values()).find(p => p.Designator === 'SW1').PrimitiveId];
				await h.mouse();
				await drive(h, 'resume');
				const high = await sample();
				assert.equal(high.high, true);
				assert.ok(high.volts > 3.29 && Math.abs(high.ma) < 0.001);
				assert.ok(!lamp('LED1').lit && lamp('LED1').ma < 0.001);
				assert.ok(Math.abs(lamp('LED4').ma - power) < 0.001);
			}
			else {
				assert.equal(h.readings.loads.length, 0);
				assert.equal(h.readings.leds.length, 0);
				assert.ok(Number.isFinite(pad.ma) && Math.abs(pad.ma) < 0.001);
			}
			const start = h.readings.us;
			await h.api().step();
			assert.equal(h.readings.us, start + 10);
			await drive(h, 'stop');
			assert.equal(h.readings.phase, 'armed');
			assert.equal(writes(), before);
			assert.equal(frames.length, 0);
		});
	}

	test('单插件独立启动 · 上电、读温湿度、暂停单步、导出，停机不丢绑定', async () => {
		const { h, frames, writes } = await paired(temperaturePage());
		const initial = writes();
		assert.ok(h.readings.standalone);
		await drive(h, 'play');
		assert.equal(h.readings.phase, 'empty');
		await h.control('sensorDemo');
		await h.control({ type: 'select', uid: 'instance-U2' });
		await h.control({ type: 'input', uid: 'instance-U2', name: 'temperature', value: 30.5 });
		await h.api().analyzer();
		await h.control({ type: 'probe', slot: 1, channel: 'A', io: 5 });
		await h.control({ type: 'probe', slot: 1, channel: 'B', io: 6 });
		await h.control({ type: 'transport', slot: 1, uid: h.readings.mcuUid, action: 'play' });
		assert.equal(h.readings.phase, 'armed');
		await drive(h, 'play');
		assert.ok(h.readings.coupled, h.messages.join(' / '));
		await h.tick();
		await drive(h, 'pause');
		assert.equal(h.readings.us, 2560);
		await h.api().step();
		assert.equal(h.readings.us, 2570);
		await drive(h, 'resume');
		for (let i = 0; i < 100; i++) {
			await h.tick();
			await h.control('snapshot');
			if (h.readings.uart.includes('t=30.50'))
				break;
		}
		assert.match(h.readings.uart, /t=30.50/);
		assert.ok(h.readings.sensor.reads > 0 && h.readings.scope.frames.length > 0);
		assert.ok(h.readings.firmwareLog.lines.some(l => l.includes('boot: ESP-IDF')));
		await drive(h, 'stop');
		assert.equal(h.readings.phase, 'armed');
		let content;
		h.sdk.sys_FileSystem.saveFile = async (blob) => {
			content = await blob.text();
		};
		await h.control({ type: 'export', format: 'jsonl', startedAt: h.readings.startedAt });
		const rows = content.trim().split('\n').map(line => JSON.parse(line));
		assert.ok(rows.some(r => r.type === 'solver_sample'));
		assert.ok(rows.some(r => r.type === 'bus' && r.ack));
		assert.equal(rows[0].clock, 'plugin-simulide-c3');
		assert.equal(writes(), initial);
		assert.equal(frames.length, 0);
		await h.api().stop();
	});
}

if (!fork && process.env.COSIM_GPIO_BIN && zip.file('dist/sim.wasm')) {
	test('无官方网表独立联算，负载改变固件，防止官方与插件会话重入', async () => {
		const { body } = await import('../../src/registry.ts');
		const page = process.env.COSIM_SHT_PAGE ? JSON.parse(readFileSync(process.env.COSIM_SHT_PAGE)).value : temperaturePage();
		const { h, sdk, parts, frames, writes } = await paired(page);
		const getPins = sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId;
		const resistor = page.parts.find(p => p.pos[0] === (process.env.COSIM_SHT_PAGE ? 'R1' : 'R2'));
		const signal = resistor.pos[3].find(p => p[0] === '2');
		parts.set('meter', { PrimitiveId: 'meter', ComponentType: 'part', Designator: 'PRV1', OtherProperty: { 'Sim Model': body('probe').uuid, 'Sim Model Title': 'PRV' } });
		sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId = id => id === 'meter' ? [wrap({ PinNumber: '1', X: signal[2], Y: signal[3] })] : getPins(id);
		const initial = writes();
		sdk.sch_PrimitiveWire.getAll = () => [];
		h.local = readFileSync(process.env.COSIM_GPIO_BIN);
		await h.api().runLocal();
		await h.tick();
		assert.equal(h.readings.us, 0);
		await drive(h, 'play');
		for (let i = 0; i < 2; i++) await h.tick();
		await drive(h, 'play');
		await drive(h, 'pause');
		assert.equal(h.readings.us, 5120, h.messages.join(' / '));
		assert.match(h.readings.uart, /^0101/);
		assert.deepEqual(h.readings.measured, [6]);
		assert.ok(h.readings.scope.waveform.some(row => Math.abs(row.v[6] - 0.00987) < 1e-5));
		assert.ok(h.readings.scope.waveform.some(row => row.v[6] === 3.3));
		await h.tick();
		await h.control('snapshot');
		assert.equal(h.readings.us, 5120);
		const { uid } = resistor;
		await h.control({ type: 'select', uid });
		await h.control({ type: 'electrical', uid, value: 10 });
		await drive(h, 'resume');
		for (let i = 0; i < 3; i++) await h.tick();
		await drive(h, 'pause');
		assert.match(h.readings.uart, /11111$/);
		assert.equal(h.readings.sensor.reads, 0);
		await h.pull('SESSION_START', {});
		assert.equal(h.readings.phase, 'armed');
		assert.ok(h.readings.hostActive);
		await drive(h, 'play');
		assert.equal(h.readings.phase, 'armed');
		await h.pull('SESSION_STOP', {});
		await drive(h, 'play');
		await h.tick();
		await drive(h, 'pause');
		assert.equal(h.readings.us, 2560);
		await drive(h, 'stop');
		assert.equal(h.readings.phase, 'armed');
		assert.equal(writes(), initial);
		assert.equal(frames.length, 0);
		await h.api().stop();
	});
}

function rpcFor(h, sdk, frame = 'destination') {
	const bus = sdk.sys_MessageBus;
	let seq = 0;
	async function request(method, params = {}, ok = true) {
		const id = `accept-${++seq}`;
		const replies = [];
		const task = bus.subscribe('prelude-reply-v2', (r) => {
			replies.push(r);
		});
		try {
			await bus.publish('prelude-request-v2', { protocolVersion: 2, id, actionId: id, origin: 'mcp', method, params: method === 'status' ? {} : { frame, ...params } });
			for (let i = 0; !replies.length && i < 100; i++) await new Promise(resolve => setImmediate(resolve));
			assert.equal(replies.length, 1, `${method} 应答数量异常 · ${h.messages.join(' / ')}`);
			const [reply] = replies;
			assert.equal(reply.id, id);
			assert.equal(reply.ok, ok, `${method} · ${reply.error || '未拒绝无效请求'}`);
			if (!ok)
				assert.ok(reply.error);
			return reply.data;
		}
		finally {
			task.cancel();
		}
	}
	return request;
}
if (f429 && process.env.COSIM_STM32_VARIANTS) {
	test('独立包 · 普通原图转换 F103RE、F407VG、F429ZI，装载各自固件并按原图读回 LED', async () => {
		const { legacyEnvironment: env } = await import('../../../kernel/sdk.ts');
		const { installF103 } = await import('../../../kernel/stm32f1/hal/index.ts');
		const { installF429 } = await import('../../../kernel/stm32f4/index.ts');
		const { f429Lamp } = await import('./f429.mjs');
		const device = mpn => env.registry.entries('device').find(([, d]) => d.match.mpn === mpn)?.[1];
		if (!device('STM32F103RET6')) installF103();
		if (!device('STM32F429ZIT6')) installF429();
		for (const [mpn, bin] of [['STM32F103RET6', 'f1'], ['STM32F407VGT6', 'f4'], ['STM32F429ZIT6', 'f4']]) {
			const d = device(mpn);
			const t = env.targets.get(d.id);
			const page = f429Lamp(d, t, 'PA4', 'PA5');
			page.components['instance-U9'].props['Supplier Part'] = d.match.lcsc;
			const { h, sdk } = await paired(page, undefined, true);
			h.doc = { documentType: 9, tabId: 'sim@project' };
			assert.equal((await rpcFor(h, sdk)('status')).controllers[0].target, t.id);
			h.local = readFileSync(process.env.COSIM_STM32_VARIANTS + '/' + bin + '.bin');
			h.local.writeUInt32LE(0x20000000 + t.sramBytes);
			await bindImage(h);
			if (compat) await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/><item itemtype="Led" CircId="Led-21"/></circuit>' });
			else await h.api().startPrelude();
			if (compat) await h.pull('SESSION_PAUSE', {});
			else await h.api().pausePrelude();
			await h.api().step();
			await h.control('snapshot');
			assert.deepEqual(h.readings.leds.map(l => l.lit), [true, false], mpn + h.messages.join(' / '));
			if (compat) await h.pull('SESSION_STOP', {});
			else await h.api().stopPrelude();
		}
	});
}

if (compat) {
	// The UI yields after a wall-clock budget. Let the C3 boot and configure
	// its own pads before clicking. Measure the circuit in simulated time.
	async function bootLamps(h) {
		for (let n = 0; n < 80; n++) {
			await h.tick();
			await h.control('snapshot');
			if (h.readings.us >= 2560)
				return;
		}
		assert.fail(`灯控固件未完成启动 ${h.messages.join(' / ')}`);
	}

	const expectedLedMa = (3.3 - 2) * 1000 / (30 + 330 + 10);

	test('本地集成只由顶部启动，开关不重算、短脉冲不丢失，暂停、单步、停止与再次启动同步', async () => {
		const manifest = JSON.parse(await zip.file('extension.json').async('string'));
		assert.equal(manifest.displayName, 'Prelude');
		assert.ok(manifest.activationEvents.onStartupFinished);
		assert.doesNotMatch(JSON.stringify(manifest.headerMenus), /cosimClock/);
		const { h, board, frames, writes, devices } = await paired(snapshot());
		const before = writes();
		const netlist = switches(board) + board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${20 + i}"/>`).join('');
		await h.pull('SESSION_START', { netlist });
		await h.tick();
		assert.equal(h.readings.phase, 'empty');
		await h.pull('SESSION_STOP', {});
		await bindImage(h);
		await h.api().clock();
		await drive(h, 'play');
		assert.equal(h.windows.size, 1);
		assert.ok(h.readings.integrated);
		assert.equal(h.readings.phase, 'armed');
		assert.equal(frames.length, 0);
		await h.pull('SESSION_START', { netlist });
		await bootLamps(h);
		assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
		const switchIds = devices.flatMap((d, i) => d.model === 'SW' ? [String(i)] : []);
		assert.equal(switchIds.length, 3);
		for (const id of switchIds) {
			const d = devices[id];
			const attr = h.sdk.sch_PrimitiveAttribute.get(`label-${id}`);
			assert.equal(attr.getState_Y() - d.y, d.ref === 'SW3' ? 16 : 25);
		}
		assert.deepEqual(h.selected, switchIds);
		assert.ok(h.readings.us < 5120);
		const lit = f => Object.keys(f).filter(id => Number(f[id][0][1]) > 0);
		assert.deepEqual(lit(frames.at(-1)), []);
		await contact(h, true);
		const count = frames.length;
		h.selected = [String(devices.findIndex(d => d.ref === 'SW1'))];
		await h.mouse();
		await contact(h, true);
		assert.equal(frames.length, count);
		assert.deepEqual(lit(frames.at(-1)), ['Led-20']);
		assert.ok(h.readings.pins.find(p => p.io === 0).volts > 3.2);
		assert.ok(Math.abs(h.readings.leds[0].ma - expectedLedMa) < 0.001);
		await Promise.all([contact(h, false), contact(h, true)]);
		assert.deepEqual(frames.slice(count).map(lit), [[], ['Led-20']]);
		await h.pull('SESSION_PAUSE', {});
		const us = h.readings.us;
		await h.tick();
		await drive(h, 'resume');
		await h.control('snapshot');
		assert.equal(h.readings.phase, 'paused');
		assert.equal(h.readings.us, us);
		await h.api().step();
		assert.ok(Math.abs(h.readings.us - us - 10) < 1e-8);
		await h.pull('SESSION_RESUME', {});
		await h.tick();
		await h.pull('SESSION_PAUSE', {});
		assert.ok(h.readings.us > us + 10 && h.readings.us <= us + 2570 + 1e-8);
		await h.pull('SESSION_STOP', {});
		assert.equal(h.readings.phase, 'armed');
		assert.deepEqual(h.selected, []);
		await h.pull('SESSION_START', { netlist });
		await h.tick();
		assert.deepEqual(lit(frames.at(-1)), []);
		h.selected = [];
		await h.mouse('clearSelected');
		await h.tick();
		assert.deepEqual(h.selected, switchIds);
		h.selected = [`label-${switchIds[0]}`];
		await h.mouse('selected');
		await h.tick();
		assert.deepEqual(h.selected, switchIds);
		assert.deepEqual(lit(frames.at(-1)), []);
		h.selected = ['unrelated'];
		await h.mouse('selected');
		await h.tick();
		await h.pull('SESSION_STOP', {});
		assert.deepEqual(h.selected, ['unrelated']);
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('两台 LA 和两台 SC 只采集各自接线，段号相同也按窗口回传', async () => {
		const ctx = await paired(temperaturePage());
		const { h } = ctx;
		await bindImage(h, 'sensorDemo');
		const refs = ['LA1', 'LA2', 'SC1', 'SC2'];
		for (const [i, ref] of refs.entries()) {
			const part = await placeMeter(ctx, ref, ['GND', i % 2 ? 'SCL' : 'SDA'], 1800 + 150 * i, 1400 - i * 100);
			await pickMeter(h, part.PrimitiveId);
			assert.equal(h.window.props.title.split(' ')[0], ref, h.messages.join(" / "));
		}
		for (let slot = 1; slot <= 4; slot++)
			await h.control({ type: 'acquisition', slot, duration: slot * 10 });
		await h.pull('SESSION_START', { netlist: '<circuit/>' });
		for (let i = 0; i < 150 && !h.instruments.get(4).scope.segment?.done; i++) {
			await h.tick();
			await h.control({ type: 'poll', slot: 4 });
		}
		for (let slot = 1; slot <= 4; slot++) {
			await h.control({ type: 'poll', slot });
			const msg = h.instruments.get(slot);
			const { segment, instrument, clips } = msg.analyzer ?? msg.scope;
			assert.equal(instrument.ref, refs[slot - 1]);
			assert.equal(segment.end - segment.start, slot * 10e9);
			assert.equal(clips.length, 2);
			assert.ok(clips[1].label.includes(slot % 2 ? 'SDA' : 'SCL'));
			await h.control({ type: 'segment', id: segment.id, startedAt: msg.startedAt, slot, index: 0 });
			assert.equal(h.segment.slot, slot);
			assert.equal(h.segment.rows.length, segment.count);
		}
		await h.pull('SESSION_STOP', {});
		await h.api().stop();
	});

	test('没有传感器时，逻辑分析仪也能同时测到限流电阻两端的不同电压', async () => {
		const context = await paired(snapshot());
		const { h, board } = context;
		await h.control('local');
		assert.equal(h.readings.phase, 'empty');
		await bindImage(h);
		await h.api().analyzer();
		await h.control({ type: 'connectClips', slot: 1, assignment: {} });
		assert.equal(h.analyzerOnly, undefined);
		const r = board.parts.find(p => p.ref === 'R1');
		const la = await placeMeter(context, 'LA1', ['GND', r.nets[1], r.nets[2]]);
		await pickMeter(h, la.PrimitiveId);
		assert.ok(h.analyzerOnly, h.messages.join(" / "));
		assert.equal(h.analyzerOnly.analyzer.clips.length, 3, h.messages.join(' / '));
		const netlist = switches(board) + board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${20 + i}"/>`).join('');
		await h.pull('SESSION_START', { netlist });
		await bootLamps(h);
		await contact(h, true);
		await h.tick();
		await h.control('snapshot');
		const recent = h.analyzerOnly.analyzer.recent;
		const current = h.readings.leds[0].ma;
		assert.ok(Math.abs(current - expectedLedMa) < 0.001, String(current));
		const matched = recent.some(([, a, b]) => a > 1.7 && b > 3.1 && Math.abs((b - a) / 330 * 1000 - current) < 0.01);
		assert.ok(matched, JSON.stringify([recent.slice(-3), current, h.messages]));
		await h.pull('SESSION_STOP', {});
		await h.api().stop();
	});

	test('启动注册仪器库，菜单复用同一库放置 LA1，工程符号库与个人库均不写入', async () => {
		const { h, sdk, parts } = await paired(temperaturePage());
		assert.equal(h.libraryRegistrations.length, 1);
		const [{ name, providers: lib }] = h.libraryRegistrations;
		assert.equal(name, 'Prelude');
		const tree = await lib.device.getClassificationTree();
		assert.equal(tree[0].name, '仪器仪表');
		const { lists } = await lib.device.getList({ query: { classification: [tree[0].name], wd: 'LA1' } });
		assert.equal(lists.length, 1);
		assert.equal(lists[0].attributes.Value, 'Prelude LA4 四通道逻辑分析仪');
		assert.equal(lists[0].attributes['Sim Model Title'], 'PRV');
		assert.equal(lists[0].attributes['Sim Model Path'], 'system');
		const device = await lib.device.getDetail(lists[0].uuid);
		assert.ok((await device.symbol.data.text()).includes('LOGIC'));
		let placed;
		sdk.sch_PrimitiveComponent.placeComponentWithMouse = item => { placed = item; return true; };
		h.doc = { documentType: 9, tabId: 'sim@project', parentProjectUuid: 'project' };
		await h.api().placeLogic();
		assert.equal(placed.uuid, lists[0].uuid);
		assert.equal(placed.libraryUuid, 'addon');
		assert.ok(![...parts.values()].some(p => p.Designator === 'LA1'));
		await placeMeter({ h, parts });
		assert.equal(h.libraryRegistrations.length, 1);
		assert.ok([...parts.values()].every(p => p.AddIntoBom && p.AddIntoPcb), '只有仿真副本应解除两个网纹标志');
		assert.equal([...parts.values()].filter(p => p.Designator === 'LA1').length, 1);
		assert.equal([...parts.values()].find(p => p.Designator === 'LA1').OtherProperty.Value, 'Prelude LA4 四通道逻辑分析仪');
		await h.api().stop();
	});

	test('LA1 为同一元件的五个端子，图上布线后双击回读，接线改变须重新核对', async () => {
		const { h, sdk, wires, parts, writes } = await paired(temperaturePage());
		await bindImage(h, 'sensorDemo');
		await placeMeter({ h, parts });
		const la = [...parts.values()].find(p => p.Designator === 'LA1');
		assert.ok(la, h.messages.join(' / '));
		const before = writes();
		assert.equal(h.api().placeAnalyzer, undefined);
		const pick = async () => {
			h.selected = [la.PrimitiveId];
			await h.mouse('selected');
		};
		await pick();
		await pick();
		assert.equal(h.window.path, '/dist/analyzer-1.html');
		assert.equal(h.window.props.maximizeButton, true);
		await h.control({ type: 'resize', slot: 1, width: 756, height: 476 });
		assert.deepEqual([h.window.width, h.window.height], [756, 476]);
		assert.ok((await zip.file('dist/panel-1.html').async('string')).includes('function installGrip'));
		const body = h.analyzerOnly.analyzer.instrument;
		assert.equal(body.pins.length, 5);
		assert.equal(h.analyzerOnly.analyzer.clips.length, 0);
		assert.equal(h.analyzerOnly.analyzer.terminals, undefined);
		await h.control({ type: 'acquisition', slot: 1, duration: 5 });
		assert.equal(h.analyzerOnly.analyzer.armed, 0);
		const route = (net, i) => {
			const w = [...wires.values()].find(p => p.getState_Net() === net);
			const line = w.getState_Line();
			const [x, y] = line.flat().slice(-2);
			const pin = body.pins[i];
			line.push([x, y, pin.x, y], [pin.x, y, pin.x, pin.y]);
			h.edit('move');
			return line;
		};
		route('GND', 0);
		route('SCL', 1);
		const line = route('SDA', 3);
		// Pro 4.1 may replace IDs on a T junction and return no bulk wires.
		for (const [id, old] of [...wires]) {
			if (!['GND', 'SCL'].includes(old.getState_Net()))
				continue;
			const PrimitiveId = `new-${id}`;
			wires.delete(id);
			wires.set(PrimitiveId, wrap({ PrimitiveId, Line: old.getState_Line(), Net: old.getState_Net() }));
		}
		sdk.sch_PrimitiveWire.getAll = () => [];
		sdk.sch_PrimitiveAttribute.getAll = () => [...wires.keys()].map(ParentPrimitiveId => wrap({ Key: 'Relevance', ParentPrimitiveId }));
		await h.control({ type: 'refreshWiring', slot: 1 });
		const clips = h.analyzerOnly.analyzer.clips;
		assert.equal(clips.map(c => c.channel).join(','), 'GND,D0,D2', h.messages.join(' / '));
		assert.ok(clips[1].label.includes('SCL') && clips[2].label.includes('SDA'));
		const rpc = rpcFor(h, sdk);
		await rpc('open', { ref: 'LA2' }, false);
		assert.ok((await rpc('open', { ref: 'LA1' })).opened);
		assert.equal(h.readings.phase, 'armed');
		await rpc('start', { paused: true });
		const { startedAt, segment } = await rpc('capture', { ref: 'LA1', ms: 100 });
		const query = { ref: 'LA1', startedAt, id: segment.id, index: 0 };
		await rpc('samples', query, false);
		await rpc('advance', { us: 100000 });
		const measured = await rpc('result');
		assert.ok(measured.instruments[0].segment.done && measured.instruments[0].segment.count > 1);
		assert.equal(h.readings.runState, 'paused');
		assert.ok(h.readings.runId);
		const first = await rpc('samples', query);
		assert.ok(first.rows.some(r => r[1] < 0.1 && r[2] === null && r[3] > 3));
		await rpc('samples', { ...query, startedAt: 'old' }, false);
		await rpc('stop');
		await rpc('samples', query, false);
		await h.control({ type: 'acquisition', slot: 1, duration: 50 });
		await h.pull('SESSION_START', { netlist: '<circuit/>' });
		assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
		for (let i = 0; i < 120 && !h.analyzerOnly?.analyzer.segment.done; i++) {
			await h.tick();
			await h.control({ type: 'poll', slot: 1 });
		}
		assert.ok(h.analyzerOnly.analyzer.segment.done);
		assert.ok(h.analyzerOnly.analyzer.recent.some(r => r[1] < 0.1 && r[2] === null && r[3] > 3));
		assert.equal(h.analyzerOnly.firmwareLog, undefined);
		await h.control({ type: 'poll', slot: 1, live: false });
		assert.equal(h.analyzerOnly.analyzer.recent.length, 0);
		await h.pull('SESSION_STOP', {});
		line.splice(-2);
		h.edit('delete');
		await h.control({ type: 'refreshWiring', slot: 1 });
		assert.equal(h.analyzerOnly.analyzer.clips.length, 2);
		assert.equal(h.analyzerOnly.analyzer.segment, undefined);
		assert.equal(writes(), before);
		await h.api().stop();
	});

	function thermalPage() {
		if (process.env.COSIM_THERMAL_PAGE)
			return JSON.parse(readFileSync(process.env.COSIM_THERMAL_PAGE)).data;
		const page = temperaturePage();
		const mcu = page.parts[0];
		const pad = Object.values(page.components[mcu.uid].pinInfoMap).find(p => p.name === 'IO7');
		pad.net = 'OUT';
		mcu.pos[3].find(p => p[0] === pad.number).splice(2, 2, 100, 200);
		const source = fixture();
		for (const [ref, template, x, nets] of [
			['R3', 'R1', 200, ['OUT', 'ANODE']],
			['LED1', 'D7', 280, ['GND', 'ANODE']],
		]) {
			const uid = `instance-${ref}`;
			const c = source.components[`instance-${template}`];
			c.props.Designator = ref;
			c.props.Device = `device-${uid}`;
			c.props.Symbol = `symbol-${uid}`;
			const pins = Object.values(c.pinInfoMap).map((p, i) => {
				p.net = nets[i];
				const left = ref === 'R3' ? i === 0 : i === 1;
				return [p.number, p.name, x + (left ? -10 : 10), 200];
			});
			page.components[uid] = c;
			page.parts.push({ uid, pos: [ref, x, 200, pins] });
		}
		page.wires.push([[100, 200, 190, 200], 'OUT'], [[210, 200, 270, 200], 'ANODE'], [[290, 200, 300, 200], 'GND']);
		return page;
	}

	async function checkThermalLamp(h, frames, uid, value, lit, gpio = 7) {
		const reads = h.readings.sensor.reads;
		const count = frames.length;
		await h.control({ type: 'input', uid, name: 'temperature', value });
		const line = `THERMO: T=${value.toFixed(2)} C GPIO${gpio}=${Number(lit)} LED=${lit ? 'ON' : 'OFF'}`;
		for (let i = 0; i < 120 && !h.readings.uart.includes(line); i++) {
			await h.tick();
			await h.control('snapshot');
		}
		assert.ok(h.readings.uart.includes(line), `${line}\n${h.readings.uart.slice(-500)}`);
		assert.ok(h.readings.sensor.reads > reads);
		const lamp = h.readings.leds[0];
		const out = h.readings.pins.find(p => p.io === gpio);
		assert.equal(out.high, lit);
		assert.ok(Math.abs(out.volts - (lit ? 3.195 : 0)) < 0.005);
		assert.equal(lamp.lit, lit);
		assert.ok(Math.abs(lamp.ma - (lit ? 3.514 : 0)) < 0.005);
		assert.ok(frames.length > count);
		assert.equal(Number(frames.at(-1)['Led-20'][0][1]) > 0, lit);
	}

	for (const local of [false, true]) {
		test(`温控灯 · ${local ? '本地任意文件名' : '内置示例'}只在顶部启动后执行，SHT31 回差联动固件、端口电压和原生灯体`, async () => {
			const { h, board, writes, frames } = await paired(thermalPage());
			const before = writes();
			const uid = board.sensors[0].uid;
			if (local) {
				h.local = await zip.file('dist/thermal.bin').async('uint8array');
				await bindImage(h);
			}
			else {
				await bindImage(h, 'thermalDemo');
			}
			await h.tick();
			await h.control('snapshot');
			assert.equal(h.readings.file, local ? 'test.bin' : '温控灯示例', h.messages.join(' / '));
			assert.equal(h.readings.phase, 'armed');
			assert.equal(h.readings.us, 0);
			assert.equal(h.readings.sensor.reads, 0);
			assert.equal(h.readings.uart, '');
			assert.equal(frames.length, 0);
			await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' });
			await h.control({ type: 'select', uid });
			assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
			for (const [value, lit] of [[22.5, false], [29, false], [30, true], [29, true], [28, false]])
				await checkThermalLamp(h, frames, uid, value, lit);
			await h.pull('SESSION_STOP', {});
			assert.equal(writes(), before);
			await h.api().stop();
		});
	}


	test('独立示例图 · 库零件直接放置，回读原生引脚，固件与顶部单时钟联动，重开后不保留固件', async (t) => {
		const h = host(fixture());
		const sdk = h.sdk;
		const parts = new Map();
		const wires = new Map();
		const frames = [];
		const listeners = new Map();
		const sheet = wrap({ PrimitiveId: 'lab', ComponentType: 'sheet', OtherProperty: {} });
		let closeTab;
		sdk.dmt_Event = { addEditorTabEventListener: (id, event, handler) => {
			assert.equal(event, 'close');
			closeTab = tabId => handler('close', { tabId });
		} };
		const { body } = await import('../../src/registry.ts');
		const { labParts } = await import('../../src/lab-parts.ts');
		const native = [
			['R', 'Resistor', '8be60972bfca48309599b114ee1ccaf4'],
			['LED', 'LED', '44bd69847a634b36a1289e6297577e87'],
			['V', 'Rail', 'e361280e076044b7ac25ead4da468c6c'],
			['G', 'Ground', 'd7342c605c3e490394b955d1289b7e9e'],
		];
		let lib;
		sdk.dmt_Project = { getCurrentProjectInfo: () => ({ uuid: 'project' }) };
		sdk.dmt_SelectControl.getCurrentDocumentInfo = () => undefined;
		sdk.dmt_EditorControl.getSplitScreenTree = () => ({ tabs: [{ tabId: 'new@project', documentType: 9 }] });
		sdk.sch_ManufactureData.getNetlistFile = () => assert.fail('独立页不应读取普通原理图');
		sdk.lib_LibrariesList = { getSystemLibraryUuid: () => 'system', registerExtendLibrary: (title, entries) => { lib = entries; return 'addon'; } };
		sdk.sch_SimulationEngine = { pushData: (kind, frame) => { if (kind === 'STREAM_DATA') frames.push(JSON.parse(frame)); } };
		Object.assign(sdk.sch_Event, {
			isEventListenerAlreadyExist: id => listeners.has(id),
			addMouseEventListener: (id, _, fn) => listeners.set(id, fn),
			addSimulationEnginePullEventListener: (id, _, fn) => { h.pull = fn; listeners.set(id, fn); },
			addPrimitiveEventListener: (id, _, fn) => listeners.set(id, fn),
			removeEventListener: id => listeners.delete(id),
		});
		for (const kind of ['Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Text'])
			sdk['sch_Primitive' + kind] = { getAll: () => [] };
		sdk.sch_PrimitiveWire = {
			getAll: () => [],
			getAllPrimitiveId: () => [],
			get: ids => ids.map(id => wires.get(id)),
			create: (Line, Net) => {
				const PrimitiveId = 'line' + wires.size;
				const w = wrap({ PrimitiveId, Line, Net });
				wires.set(PrimitiveId, w);
				return w;
			},
			delete: ids => ids.every(id => wires.delete(id)),
		};
		sdk.sch_PrimitiveAttribute = { getAll: () => [...wires.keys()].map(ParentPrimitiveId => wrap({ ParentPrimitiveId, Key: 'Relevance' })) };
		sdk.sch_PrimitiveComponent = {
			getAllPrimitiveId: () => ['lab'],
			getAll: kind => [...(kind ? [] : [sheet]), ...[...parts.values()].map(wrap)],
			getAllPinsByPrimitiveId: id => parts.get(id).pins.map(wrap),
			create: async (item, X, Y, sub, Rotation) => {
				const PrimitiveId = 'part' + parts.size;
				const spec = labParts.find(p => p.deviceId === item.uuid);
				const entry = spec && await lib.device.getDetail(item.uuid);
				const [type, title, model] = native.find(([n]) => body(n).uuid === item.uuid) ?? [];
				const layout = spec ? spec.pins : (type === 'G' ? [[0, 0]] : type === 'V' ? [[Rotation ? -10 : 10, 0]] : Rotation ? [[0, -20], [0, 20]] : [[-20, 0], [20, 0]]).map(([x, y], i) => ({ number: String(i + 1), name: String(i + 1), x, y }));
				const p = {
					PrimitiveId, ComponentType: 'part', Component: item, Symbol: { uuid: entry?.symbol.uuid }, X, Y, Rotation, Mirror: false,
					OtherProperty: entry?.attributes ?? { 'Sim Model Title': title, 'Sim Model': model, 'SimulIDE Params': '{}' },
					pins: layout.map(pad => ({ PinNumber: pad.number, PinName: pad.name, X: X + pad.x, Y: Y + pad.y })),
				};
				parts.set(PrimitiveId, p);
				return wrap(p);
			},
			modify: (id, patch) => Object.assign(parts.get(id), { Designator: patch.designator, OtherProperty: patch.otherProperty }),
			delete: ids => ids.every(id => parts.delete(id)),
		};
		const api = h.api();
		api.activate('onStartupFinished');
		const request = rpcFor(h, sdk, 'lab');
		await request('place_thermal', { project: 'other' }, false);
		assert.equal(parts.size, 0);
		await t.test('仪器菜单与库使用同一器件，取消鼠标放置不留图元', async () => {
			const { scope, logic } = await import('../../src/instrument-library.ts');
			const cursor = [];
			sdk.sch_PrimitiveComponent.placeComponentWithMouse = (device) => { cursor.push(device); return true; };
			await api.placeScope();
			await api.placeLogic();
			assert.deepEqual(cursor, [scope, logic].map(item => ({ libraryUuid: 'addon', uuid: item.deviceId })));
			assert.equal(parts.size + wires.size, 0);
		});
		const state = await request('place_thermal', { project: 'project' });
		assert.equal(state.page, 'lab');
		assert.equal(state.ready, true);
		assert.equal(wires.size, 14);
		assert.equal(parts.size, 16);
		assert.equal((await request('preflight')).ok, true);
		const bound = await request('bindings');
		assert.equal(bound.readOnly, true);
		const chip = bound.rows.find(p => p.ref === 'U1');
		const sensor = bound.rows.find(p => p.ref === 'TH1');
		assert.equal(chip.pins.find(p => p.number === '4').net, sensor.pins.find(p => p.name === 'SDA').net);
		assert.deepEqual(bound.rows.find(p => p.ref === 'LED1').choice.pins, { 1: '2', 2: '1' });
		await request('apply', { bindings: {} }, false);
		await request('place_thermal', { project: 'project' }, false);
		const before = JSON.stringify([...parts, ...wires]);
		h.local = await zip.file('dist/thermal.bin').async('uint8array');
		await request('open', { ref: 'U1' });
		await bindImage(h);
		assert.equal((await request('status')).file, 'test.bin', h.messages.join(' / '));
		assert.equal(frames.length, 0);
		await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' });
		await h.control({ type: 'select', uid: 'lab-part1' });
		assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
		for (const [value, lit] of [[22.5, false], [30, true], [29, true], [28, false]]) {
			await request('input', { ref: 'TH1', name: 'temperature', value });
			await checkThermalLamp(h, frames, 'lab-part1', value, lit);
		}
		await h.pull('SESSION_STOP', {});
		assert.equal(JSON.stringify([...parts, ...wires]), before);
		await t.test('同图并联 OSC 与 LA，公共地从 LED 阴极导出，三路探针与灯体同帧更新', async () => {
			const { instrumentProperties, logic } = await import('../../src/instrument-library.ts');
			function instrument(ref, props, pins) {
				parts.set(ref, {
					PrimitiveId: ref, ComponentType: 'part', Designator: ref, OtherProperty: props,
					pins: pins.map(([PinName, X, Y], i) => ({ PinNumber: String(i + 1), PinName, X, Y })),
				});
			}
			instrument('OSC2', { 'Sim Model Title': 'Scope', 'Sim Model': body('oscilloscope').uuid }, [
				['A', 520, 260], ['B', 500, 260], ['C', 480, 260], ['D', 460, 260], ['GND', 420, 215], ['Ext Trig', 420, 200],
			]);
			instrument('LA3', instrumentProperties(logic, 'system'), [
				['GND', 820, 245], ['D0', 820, 310], ['D1', 820, 295], ['D2', 820, 280], ['D3', 820, 265],
			]);
			// Native repeat placement selects the new instrument while the cursor
			// preview still carries its designator. A single click must stay quiet.
			parts.set('cursor', { ...parts.get('LA3'), PrimitiveId: 'cursor' });
			h.selected = ['LA3'];
			const messageCount = h.messages.length;
			await listeners.get('prelude-page-v1-mouse')('selected');
			assert.equal(h.messages.length, messageCount);
			parts.delete('cursor');
			h.selected = [];
			for (const [net, x, y, joint] of [['SDA', 520, 490, 310], ['SCL', 500, 450, 295], ['LED_OUT', 480, 350, 280]]) {
				const wire = [...wires.values()].find(w => w.getState_Net() === net);
				wire.getState_Line().push([x, y, x, joint], [x, joint, x, 260], [x, joint, 820, joint]);
			}
			const ground = x => [...wires.values()].find(w => w.getState_Net() === 'GND' && w.getState_Line().flat().includes(x));
			ground(285).getState_Line().push([300, 330, 300, 215], [300, 215, 420, 215]);
			ground(800).getState_Line().push([770, 350, 770, 245], [770, 245, 820, 245]);
			const preflight = await request('preflight');
			assert.equal(preflight.analyzer, 'LA3', JSON.stringify(preflight.issues));
			const targets = ['Resistor-8-lPin', 'Resistor-9-lPin', 'Resistor-10-lPin', 'Led-20-rPin'];
			const netlist = '<circuit><item itemtype="Led" CircId="Led-20"/>'
				+ [10000, 10000, 330].map((ohms, i) => `<item itemtype="Resistor" CircId="Resistor-${8 + i}" Resistance="${ohms} Ω"/>`).join('')
				+ targets.map((pin, i) => `<item itemtype="Probe" CircId="Probe-${i + 1}" voltMes="${pin}"/>`).join('') + '</circuit>';
			h.selected = ['LA3'];
			for (let i = 0; i < 2; i++)
				await listeners.get('prelude-page-v1-mouse')('selected');
			const slot = h.readings.panels.indexOf('@analyzer:LA3');
			assert.ok(slot >= 0);
			await h.control({ type: 'refreshWiring', slot });
			await h.control({ type: 'acquisition', slot, duration: 50 });
			assert.equal(h.analyzerOnly.analyzer.armed, 50, h.messages.join(' / '));
			frames.length = 0;
			await h.pull('SESSION_START', { netlist });
			await h.control({ type: 'select', uid: 'lab-part1' });
			assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
			assert.equal(h.analyzerOnly.analyzer.segment.end - h.analyzerOnly.analyzer.segment.start, 50e9);
			await checkThermalLamp(h, frames, 'lab-part1', 30, true);
			const [sda, scl, output, groundKey] = targets.map((pin, i) => `Probe-${i + 1}-${pin}`);
			for (const key of [sda, scl]) {
				const values = frames.flatMap(f => f[key].map(row => row[1]));
				assert.ok(values.some(v => v < 0.02) && values.some(v => v > 3.29));
			}
			assert.ok(frames.at(-1)[output].at(-1)[1] > 3.19);
			for (const frame of frames) {
				assert.ok(frame[groundKey].length && frame[groundKey].every(row => row[1] === 0));
				assert.equal(frame[groundKey].at(-1)[0], frame['Led-20'][0][0]);
			}
			await h.pull('SESSION_STOP', {});
		});
		await h.api().stop();
		const fresh = await request('status');
		assert.equal(fresh.ready, true);
		assert.equal(fresh.controllers[0].file, null);
		await request('open', { ref: 'U1' });
		await request('open', { ref: 'TH1' });
		assert.equal(h.windows.size, 2);
		sdk.sys_IFrame.isIFrameAlreadyExist = () => false;
		await closeTab('other@project');
		assert.equal(h.windows.size, 2);
		await closeTab('new@project');
		assert.equal(h.windows.size, 0);
		await t.test('显示屏库按型号检索，放置四针器件、回读接线并双击打开器件窗口', async () => {
			const category = '显示屏';
			assert.ok((await lib.device.getClassificationTree()).some(c => c.name === category));
			const screens = [];
			for (const [word, profile, x] of [['SSD1306', 'oled.ssd1306-i2c', 1150], ['LCD1602', 'lcd.hd44780-pcf8574', 1500]]) {
				const { lists } = await lib.device.getList({ query: { classification: [category], wd: word } });
				assert.equal(lists.length, 1);
				const entry = await lib.device.getDetail(lists[0].uuid);
				assert.equal(entry.attributes['Cosim Device'], profile);
				const symbol = await lib.symbol.getDetail(entry.symbol.uuid);
				const source = (await symbol.data.text()).trim().split('\n').map(line => JSON.parse(line));
				assert.ok(source.some(row => row[0] === 'RECT' && row[9] === 'glass'));
				assert.deepEqual(source.filter(row => row[3] === 'NAME').map(row => row[4]), ['GND', 'VCC', 'SCL', 'SDA']);
				const item = await sdk.sch_PrimitiveComponent.create({ libraryUuid: 'addon', uuid: entry.uuid }, x, 460, undefined, 0);
				const id = item.getState_PrimitiveId();
				const ref = entry.attributes.Designator;
				await sdk.sch_PrimitiveComponent.modify(id, { designator: ref, otherProperty: item.getState_OtherProperty() });
				screens.push({ id, ref, profile });
				// Tap the existing temperature sensor's actual two lines, supply and return.
				for (const [name, a, b, bend] of [['GND', 885, 430, 545], ['VCC', 890, 490, 385], ['SCL', 710, 450, 615], ['SDA', 725, 490, 310]]) {
					const { X, Y } = parts.get(id).pins.find(p => p.PinName === name);
					await sdk.sch_PrimitiveWire.create([[a, b, a, bend], [a, bend, X, bend], [X, bend, X, Y]]);
				}
			}
			sdk.sch_PrimitiveComponent.get = id => wrap(parts.get(id));
			h.selected = [screens[0].id];
			await listeners.get('prelude-lab-selection')('selected');
			assert.deepEqual(h.selected, [screens[0].id], '未建立会话也应保留单击选择供原生旋转');
			assert.equal(h.windows.size, 0);
			const { rows } = await request('bindings');
			const sensor = rows.find(r => r.ref === 'TH1');
			for (const { id, ref, profile } of screens) {
				const row = rows.find(r => r.ref === ref);
				assert.equal(row.choice.profile, profile);
				for (const name of ['SDA', 'SCL'])
					assert.equal(row.pins.find(p => p.name === name).net, sensor.pins.find(p => p.name === name).net);
				for (let i = 0; i < 2; i++) {
					h.selected = [id];
					await listeners.get('prelude-page-v1-mouse')('selected');
					if (!i) assert.deepEqual(h.selected, [id], '停机时不得清除单击选择');
				}
				assert.equal(h.window.props.title, ref);
				assert.ok(zip.file(h.window.path.slice(1)));
				assert.equal(h.readings.selected, row.uid);
			}
			await closeTab('new@project');
		});
		await t.test('串口 MQTT 空白页菜单 · 双击 MQ1、主控选 AT、顶部启动和暂停、MQTT 下行驱动原生灯', async () => {
			parts.clear();
			wires.clear();
			frames.length = 0;
			// Same display name, two open tabs and no current document metadata on 4.1.128.
			sdk.dmt_EditorControl.getSplitScreenTree = () => ({ tabs: ['existing', 'new'].map(key =>
				({ title: 'Simulide1', tabId: key + '@project', documentType: 9 })) });
			sdk.sys_Dialog.showConfirmationMessage = () => assert.fail('示例直接生成');
			await api.placeMqttLab();
			await api.placeTemperatureLab();
			assert.match(h.messages.at(-1), /不覆盖/);
			assert.equal(parts.size, 19, h.messages.join(' / '));
			assert.equal(wires.size, 18);
			const before = JSON.stringify([...parts, ...wires]);
			const entry = [...parts.values()].find(p => p.Designator === 'MQ1');
			for (let n = 0; n < 2; n++) {
				h.selected = [entry.PrimitiveId];
				await listeners.get('prelude-page-v1-mouse')('selected');
			}
			assert.equal(h.window.path, '/dist/mqtt-1.html', h.messages.join(' / '));
			let panel;
			sdk.sys_MessageBus.subscribe('prelude-telemetry-v1-mqtt-1', (value) => {
				panel = value;
			});
			const poll = () => h.control({ type: 'mqtt', slot: 1, action: 'poll' });
			const broker = new OfflineBroker();
			const url = 'ws://127.0.0.1:58083/mqtt';
			let connection;
			sdk.sys_WebSocket = {
				register: (id, address, receive, open, protocol) => {
					assert.equal(address, url);
					assert.equal(protocol, 'mqtt');
					connection = broker.transport(url, { open: () => queueMicrotask(open), data: data => receive({ data }) });
				},
				send: (_, data) => connection.send(data),
				close: () => connection.close(),
			};
			const send = payload => broker.deliver('lab/01/led', new TextEncoder().encode(payload));
			await poll();
			assert.equal(panel.running, false);
			assert.equal(panel.config.url, '');
			await h.control({ type: 'mqtt', slot: 1, action: 'save', baud: 115200, authorizedUrl: url, config: { ...panel.config, url } });
			assert.equal(panel.saved, true);
			assert.equal(connection, undefined);
			await h.control({ type: 'firmware', uid: 'lab-part0', action: 'mqttDemo', slot: 0 });
			assert.equal(frames.length, 0);
			await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' });
			await h.control({ type: 'select', uid: 'lab-part0' });
			async function waitFor(topic, value) {
				for (let i = 0; i < 280; i++) {
					await h.tick();
					await poll();
					if (panel.events.some(e => e.topic === topic && e.type === 'pub' && e.payload === value))
						return;
				}
				assert.fail(JSON.stringify({ topic, value, panel, messages: h.messages }));
			}
			await waitFor('lab/01/temperature', '22.50');
			assert.equal(panel.errors, 0);
			await h.pull('SESSION_PAUSE', {});
			await poll();
			assert.equal(panel.paused, true);
			await h.pull('SESSION_RESUME', {});
			for (const value of ['1', '0']) {
				await send(value);
				await waitFor('lab/01/led/state', value);
				assert.equal(Number(frames.at(-1)['Led-20'][0][1]) > 0, value === '1');
			}
			await h.pull('SESSION_STOP', {});
			await poll();
			assert.equal(panel.running, false);
			assert.equal(panel.connected, false);
			assert.ok(panel.events.length > 0);
			assert.equal(JSON.stringify([...parts, ...wires]), before);
			await closeTab('new@project');
		});
	});

	test('集成包 · 绑定面板按 F429 构建项列出 176 脚模型与示例模块', async () => {
		const { h, sdk } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const { models } = await rpcFor(h, sdk)('bindings');
		assert.equal(models.find(m => m.target === 'stm32f103c8' && !m.virtual)?.pins.length, 48);
		const { capabilities } = await import('../../../cli/index.mjs');
		const physicalParts = capabilities().devices.filter(d => d.mpn?.startsWith('STM32') && d.lcsc);
		assert.equal(physicalParts.length, 30);
		for (const d of physicalParts) {
			const part = models.find(m => m.id === d.id);
			if (!f429 && d.mpn.startsWith('STM32F4')) {
				assert.equal(part, undefined);
				continue;
			}
			for (const field of ['lcsc', 'footprint', 'target', 'engine', 'imageLimit', 'sramBytes'])
				assert.equal(part[field], d[field], d.mpn + ' ' + field);
			assert.equal('LQFP' + part.pins.length, d.footprint);
		}
		const found = models.filter(m => m.target === 'stm32f429ig');
		assert.equal(found.length, f429 ? 2 : 0);
		if (f429) {
			const physical = found.find(model => model.id === 'st.stm32f429igt6.lqfp176.v1');
			const virtual = found.find(model => model.id === 'st.stm32f429ig.virtual.v1');
			assert.equal(physical.pins.length, 176);
			assert.equal(physical.pins.find(p => p.number === '40').role, 'PA0');
			assert.ok(virtual.pins.some(p => p.role === 'PB15'));
		}
	});


	if (f429 && process.env.COSIM_F429_DIR) {
		// Optional developer fixtures. No debugger preset or example symbols
		// are read from the package. The host imports a local binary.
		const fixtures = process.env.COSIM_F429_DIR;
		const netlist = '<circuit><item itemtype="Led" CircId="Led-20"/><item itemtype="Led" CircId="Led-21"/></circuit>';
		let f429Lamp;
		async function loadLocalImage(name) {
			// Only the synthetic host uses this registry for symbol anchors.
			// Device matching, local import and the CPU run in the bundle.
			if (!f429Lamp) {
				const { installF429 } = await import('../../../kernel/stm32f4/index.ts');
				const { legacyEnvironment } = await import('../../../kernel/sdk.ts');
				if (!legacyEnvironment.registry.list('device').includes('st.stm32f429igt6.lqfp176.v1')) installF429();
				({ f429Lamp } = await import('./f429.mjs'));
			}
			const session = await paired(f429Lamp(), undefined, true);
			const { h, sdk, board } = session;
			h.doc = { documentType: 9, tabId: 'sim@project' };
			const request = rpcFor(h, sdk);
			assert.equal((await request('status')).controllers[0].target, 'stm32f429ig');
			h.local = readFileSync(`${fixtures}/${name}.bin`);
			await bindImage(h);
			await h.control('snapshot');
			assert.equal(h.readings.phase, 'armed', h.messages.join(' / '));
			assert.equal(h.readings.terminalNames[16], 'PB0');
			assert.equal(board.gpio.get(16), 'A');
			assert.equal(board.gpio.get(17), 'B');
			return session;
		}

		test('集成包 · F429 全脚符号导入两份本地固件，40 µs 核对 PB0 与 PB1 的低电平灯态', async () => {
			for (const name of ['normal', 'one-output']) {
				const { h } = await loadLocalImage(name);
				await h.pull('SESSION_START', { netlist });
				await h.pull('SESSION_PAUSE', {});
				for (let i = 0; i < 4; i++) await h.api().step();
				await h.control('snapshot');
				assert.equal(h.readings.us, 40, h.messages.join(' / '));
				const [d0, d1] = h.readings.leds;
				assert.deepEqual([d0.ref, d0.lit, d1.ref, d1.lit], ['D7', false, 'D3', name === 'normal'], h.messages.join(' / '));
				assert.ok(d0.ma !== null && Math.abs(d0.ma) < 0.01);
				const expected = name === 'normal' ? (3.3 - 2) * 1000 / (30 + 510 + 10) : 0;
				assert.ok(d1.ma !== null && Math.abs(d1.ma - expected) < 0.01);
				await h.pull('SESSION_STOP', {});
			}
		});

		test('集成包 · F429 固件面板从复位向量逐指令调试，核对 SRAM、双灯与 SVC 返回', async () => {
			const { h, sdk, writes } = await loadLocalImage('normal');
			const initial = writes();
			const capture = process.env.COSIM_F429_CAPTURE === '1' ? {} : undefined;
			function record(label) {
				if (capture) capture[label] = structuredClone(h.readings);
			}
			const labels = Object.fromEntries([...readFileSync(`${fixtures}/normal.nm`, 'utf8')
				.matchAll(/^([a-f0-9]+) \w (\w+)$/gm)].map(([, address, label]) => [label, Number.parseInt(address, 16)]));
			const uid = h.readings.mcuUid;
			const slot = h.readings.panels.indexOf(uid);
			assert.equal(h.window.path, '/iframe/firmware.html');
			assert.equal(slot, 0);
			assert.equal(h.readings.debugEnabled, true);
			assert.equal('debugPoints' in h.readings, false);
			assert.equal('courseExamples' in h.readings, false);
			record('armed');
			// The same private bus carries the panel's requests and telemetry.
			// Never call the kernel, a controller method or a separate debugger.
			const publish = cmd => sdk.sys_MessageBus.publish('prelude-control-v1', cmd);
			const send = async (action, address) => {
				const previous = h.readings;
				await publish(action === 'debugMemory'
					? { type: action, uid, slot, address }
					: { type: 'transport', action, uid, slot, address });
				assert.notEqual(h.readings, previous, action + ' 应主动刷新固件面板');
				return h.readings.debug;
			};
			const step = async () => {
				const before = h.readings.debug;
				const next = await send('instruction');
				assert.equal(h.readings.phase, 'paused', h.messages.join(' / '));
				assert.equal(next.retired, before.retired + 1);
				assert.equal(next.us, before.us + 1 / 16); // HSI at 16 MHz
				assert.equal(next.pc, next.registers.PC);
				return next;
			};
			// A stale panel cannot start the processor for a different slot.
			await publish({ type: 'transport', action: 'debugStart', uid, slot: slot + 1 });
			await publish('snapshot');
			assert.equal(h.readings.phase, 'armed');
			const start = await send('debugStart');
			assert.equal(h.readings.phase, 'paused', h.messages.join(' / '));
			record('reset');
			assert.deepEqual([start.pc, start.us, start.retired, start.registers.SP],
				[labels.reset, 0, 0, labels.stack_top]);
			assert.equal(start.memory, undefined);
			assert.equal(start.requestedAddress, undefined);
			assert.ok(!('leds' in start));
			const first = await send('debugMemory', 0x20000040);
			assert.equal(first.memory.address, 0x20000040);
			assert.equal(first.memory.bytes.length, 16);
			assert.equal(Buffer.from(first.memory.bytes).readUInt32LE(), 0);
			assert.equal((await step()).registers.R0, labels.inputs);
			const operands = (await step()).registers;
			assert.deepEqual([operands.R1, operands.R2], [12, 34]);
			assert.equal((await step()).registers.R3, 46);
			assert.equal((await step()).registers.R0, 0x20000040);
			const sum = await step();
			assert.equal(sum.pc, labels.sum_written);
			assert.equal(Buffer.from(sum.memory.bytes).readUInt32LE(), 46);
			const blocked = await send('debugMemory', 0x40011004);
			assert.equal(blocked.memory, undefined);
			assert.deepEqual(blocked.accesses, sum.accesses);
			assert.equal(blocked.us, sum.us);
			const watch = await send('debugMemory', 0x20002000);
			assert.equal(watch.retired, sum.retired);
			assert.equal(watch.memory.address, 0x20002000);
			const maximum = await send('runToPC', labels.max_written);
			assert.equal(maximum.pc, labels.max_written);
			assert.equal(Buffer.from(maximum.memory.bytes).readUInt32LE(), 91);
			const outputs = await send('runToPC', labels.alternate);
			assert.equal(outputs.pc, labels.alternate);
			assert.equal(Buffer.from(outputs.memory.bytes).subarray(0, 7).toString(), 'M4 lab\0');
			assert.equal(outputs.registers.R4, 0x13579bdf);
			const changes = [];
			for (let n = 0; n < 64 && h.readings.debug.pc !== labels.before_svc; n++) {
				const point = await step();
				for (const op of point.accesses) {
					if (op.kind !== 'write' || op.address !== 0x40020414) continue;
					assert.equal(op.bytes, 4);
					assert.equal(point.registers['GPIOB.ODR'], op.value);
					changes.push(op.value);
					for (const [io, ref] of [[16, 'D7'], [17, 'D3']]) {
						const pad = point.pins.find(p => p.io === io);
						const led = h.readings.leds.find(p => p.ref === ref);
						const low = !(op.value & (1 << (io - 16)));
						assert.equal(pad.name, h.readings.terminalNames[io]);
						assert.equal(led.lit, low);
						assert.equal(pad.drive, low ? 0 : 3.3);
						assert.ok(Math.abs(pad.volts - (low ? 1.3 * 30 / 550 : 3.3)) < 0.01);
						assert.ok(Math.abs(led.ma - (low ? 1300 / 550 : 0)) < 0.01);
						assert.ok(Math.abs(pad.ma + led.ma) < 0.01, '本夹具每脚只有一条低有效负载');
					}
				}
			}
			assert.deepEqual(changes, [2, 1]);
			const before = await send('runToPC', labels.before_svc);
			assert.equal(before.pc, labels.before_svc);
			const beforeLights = structuredClone(h.readings.leds);
			record('before_svc');
			const subscribe = targets => publish({ type: 'watch', slot, uid, targets });
			const lamp = h.readings.devices.find(d => d.ref === 'D3').uid;
			const resistor = h.readings.devices.find(d => d.ref === 'R2').uid;
			assert.equal(h.readings.branches.length, 0);
			await subscribe([lamp]);
			record('lamp');
			await subscribe([lamp, resistor]);
			record('watched');
			assert.deepEqual(h.readings.watches[uid], [lamp, resistor]);
			assert.equal(h.readings.debug.retired, before.retired);
			assert.deepEqual(h.readings.branches.map(b => b.ref), ['D3']);
			assert.ok(h.readings.loads.find(r => r.uid === resistor).mw > 2);
			assert.ok(h.readings.branches[0].mw > 4);
			await subscribe([resistor]);
			record('resistor');
			assert.equal(h.readings.branches.length, 0);
			await subscribe([]);
			assert.ok(!h.readings.watches[uid]);
			const handler = await step();
			record('svc');
			assert.deepEqual([handler.pc, handler.registers.IPSR, handler.registers.SP],
				[labels.supervisor, 11, before.registers.SP - 32]);
			const stack = await send('debugMemory', handler.registers.SP + 16);
			assert.equal(Buffer.from(stack.memory.bytes).readUInt32LE(8), labels.finished);
			const returned = await step();
			assert.deepEqual([returned.pc, returned.registers.IPSR, returned.registers.SP],
				[labels.finished, 0, before.registers.SP]);
			await send('debugStop');
			assert.equal(h.readings.phase, 'armed');
			assert.ok(!h.readings.debug);
			record('stopped');
			// The original menu and native session must still own their stop events.
			await h.pull('SESSION_START', { netlist });
			await h.pull('SESSION_PAUSE', {});
			await publish('snapshot');
			assert.equal(h.readings.phase, 'paused');
			await step();
			await send('debugStop');
			assert.equal(h.readings.phase, 'paused');
			await h.pull('SESSION_STOP', {});
			await publish('snapshot');
			assert.equal(h.readings.phase, 'armed');
			// Import a fresh copy so an earlier RAM request cannot carry over.
			// An explicit PC works without a bundled symbol table.
			await bindImage(h);
			const restart = await send('debugStart');
			assert.deepEqual([restart.pc, restart.us, restart.retired], [labels.reset, 0, 0]);
			assert.equal(restart.requestedAddress, undefined);
			assert.equal(restart.memory, undefined);
			assert.equal((await step()).registers.R0, labels.inputs);
			const invalid = await send('runToPC', labels.before_svc + 1);
			assert.equal(invalid.retired, 1);
			await send('debugMemory', 0x20002000);
			const hit = await send('runToPC', labels.before_svc);
			assert.equal(hit.pc, labels.before_svc);
			assert.equal(hit.retired, before.retired);
			assert.deepEqual(h.readings.leds, beforeLights);
			assert.ok(!('leds' in hit));
			const interrupt = await step();
			assert.equal(interrupt.pc, labels.supervisor);
			assert.equal(interrupt.registers.IPSR, 11);
			await send('debugStop');
			assert.equal(h.readings.phase, 'armed');
			assert.equal(writes(), initial);
			if (capture)
				writeFileSync(`${fixtures}/plugin-readings.json`, JSON.stringify(capture, null, 2) + '\n');
		});
	}

	test('集成包 · 两种脚序的排座绑定 OLED 和 LCD1602，与 SHT31 共用 F103 的一条总线', async (t) => {
		const screens = [
			['J1', 'oled.ssd1306-i2c', { SDA: '1', VCC: '2', GND: '3', SCL: '4' }],
			['J2', 'lcd.hd44780-pcf8574', { SCL: '1', GND: '2', SDA: '3', VCC: '4' }],
		];
		const { h, sdk, board, parts, writes } = await paired(temperaturePage(), (source) => {
			// Extend four actual nets without adding a new supply symbol.
			const tap = (x, y) => source.wires.find(([line]) => line[0] === x && line[1] === y)[0];
			tap(70, 50).push(70, 50, 70, 250, 70, 250, 440, 250, 440, 250, 560, 250);
			tap(40, 50).push(40, 50, 40, 290, 40, 290, 440, 290, 440, 290, 560, 290);
			for (const y of [110, 150])
				tap(100, y).push(320, y, 440, y, 440, y, 560, y);
			for (const [i, [ref, , order]] of screens.entries()) {
				const x = 440 + 120 * i;
				const pins = Object.entries(order).map(([role, number]) => [number, 'P' + number, x, { SDA: 110, SCL: 150, GND: 250, VCC: 290 }[role]]);
				source.parts.push({ uid: ref, pos: [ref, x, 200, pins] });
				source.components[ref] = {
					props: { Designator: ref, Device: 'socket-' + ref, Symbol: 'header-4' },
					pinInfoMap: Object.fromEntries(Object.entries(order).map(([role, number]) =>
						[number, { number, name: 'P' + number, net: role === 'VCC' ? '3V3' : role }])),
				};
			}
		});
		const send = command => sdk.sys_MessageBus.publish('prelude-map-control-v1', command);
		await send({ type: 'snapshot' });
		const { token, rows, models } = h.mapping;
		const bindings = Object.fromEntries(rows.map(row => [row.uid, row.choice]));
		const uid = board.mcu.uid;
		const target = models.find(m => m.target === 'stm32f103c8' && m.virtual);
		const roles = { VDD: '3V3', NRST: 'EN', EP: 'EP', GND: 'GND', PB7: 'IO5', PB6: 'IO6' };
		const pads = Object.fromEntries(rows.find(row => row.uid === uid).pins.map(p => [p.name, p.number]));
		bindings[uid] = { profile: target.id, pins: Object.fromEntries(target.pins.filter(p => roles[p.role]).map(p => [p.number, pads[roles[p.role]]])) };
		for (const [ref, profile, order] of screens) {
			assert.equal(rows.find(row => row.uid === ref).origin, 'unbound');
			const model = models.find(m => m.id === profile);
			assert.equal(model.category, 'display');
			bindings[ref] = { profile, pins: Object.fromEntries(model.pins.map(p => [p.number, order[p.role]])) };
		}
		const apply = send({ type: 'apply', token, bindings, remember: [] });
		for (let i = 0; i < 50 && h.doc; i++) await new Promise(resolve => setImmediate(resolve));
		if (!h.doc) h.tick();
		await apply;
		assert.ok(!h.mapping.error, h.mapping.error);
		assert.equal(h.readings.phase, 'empty');
		const before = writes();
		const draws = [];
		const clears = [];
		sdk.dmt_EditorControl.generateIndicatorMarkers = (marks, color, width, zoom, tab) => {
			draws.push({ marks, color, width, zoom, tab });
			return true;
		};
		sdk.dmt_EditorControl.removeIndicatorMarkers = tab => {
			clears.push(tab);
			return true;
		};
		const image = process.env.COSIM_DISPLAY_BIN || '../lab/display/screens.bin';
		await t.test('未打开窗口时在同一仿真图显示两屏，暂停后双击查看原始帧，停机清屏', { skip: !existsSync(image) }, async () => {
			h.local = readFileSync(image);
			await bindImage(h);
			assert.equal(h.readings.phase, 'armed', h.messages.join(' / '));
			await h.pull('SESSION_START', { netlist: '<circuit/>' });
			for (let i = 0; i < 400 && h.readings.us < 350000; i++) {
				await h.tick();
				await h.control('snapshot');
			}
			assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
			assert.ok(h.readings.us >= 350000, String(h.readings.us));
			assert.deepEqual(h.readings.displays, []);
			await h.pull('SESSION_PAUSE', {});
			const latest = draws.at(-1);
			assert.ok(latest, h.messages.join(' / '));
			assert.equal(latest.tab, 'sim@project');
			assert.equal(latest.zoom, false);
			assert.ok(latest.width > 0 && latest.width <= 1);
			const boxes = latest.marks.filter(m => m.type === 'rectangle');
			assert.deepEqual(boxes.map(m => m.right - m.left).sort((x, y) => x - y), [100, 132]);
			assert.ok(boxes.every(m => latest.marks.some(l => l.type === 'line' && l.startX > m.left && l.endX < m.right && l.startY < m.top && l.startY > m.bottom)));
			const count = draws.length;
			await h.tick();
			assert.equal(draws.length, count);
			for (const [ref] of screens) {
				const part = [...parts.values()].find(p => p.OtherProperty.CosimUID === ref);
				for (let i = 0; i < 2; i++) {
					h.selected = [part.PrimitiveId];
					await h.mouse('selected');
				}
				assert.equal(h.window.props.title, ref);
				assert.ok(h.readings.panels.includes(ref));
			}
			await h.control('snapshot');
			const oled = h.readings.displays.find(d => d.uid === 'J1');
			const lcd = h.readings.displays.find(d => d.uid === 'J2');
			assert.deepEqual([oled.kind, oled.on, oled.writes], ['oled', true, 1055]);
			assert.ok(oled.pixels.some(Boolean));
			assert.deepEqual([lcd.kind, lcd.on, lcd.writes], ['lcd', true, 246]);
			assert.deepEqual(lcd.lines, ['STM32F103  READY', 'PA0 LOW    #0000']);
			assert.equal(h.readings.sensor.reads, 0);
			await h.pull('SESSION_STOP', {});
			assert.deepEqual(h.readings.displays, []);
			assert.equal(clears.length, draws.length);
			assert.ok(clears.every(tab => tab === 'sim@project'));
		});
		assert.equal(writes(), before);
		await h.api().stop();
	});

	for (const [key, chip, pc] of [
		['f103cb', 'stm32f103cb', 0x0800000a], ['f411ce', 'stm32f411ce', 0x0800000a],
		['classic', 'esp32', 0x4000fda0], ['c6', 'esp32c6', 0x40001680],
		['soc-f407', 'stm32f407.soc', 0x0800000a], ['cube-led', 'stm32f103c8.soc', 0x08000284],
		['p4rev3', 'esp32p4rev3', 0x4fc00b10],
	]) test('调试 · ' + chip + ' 转接、绑定本地固件、图页单步', async () => {
		const { h, sdk, board } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const uid = board.mcu.uid;
		const { rows, models } = await request('bindings');
		const original = Object.fromEntries(rows.map(r => [r.uid, r.choice]));
		if (key === 'f411ce' && process.env.COSIM_DEBUG_CAPTURE)
			writeFileSync(process.env.COSIM_DEBUG_CAPTURE + '.bindings', JSON.stringify({ rows, models, selected: uid, token: 'fixture' }));
		const target = models.find(m => m.target === chip && m.virtual);
		assert.ok(target);
		const physical = Object.fromEntries(rows.find(r => r.uid === uid).pins.map(p => [p.name, p.number]));
		const roles = { VDD: '3V3', EN: 'EN', NRST: 'EN', EP: 'EP', GND: 'GND', PA0: 'IO5', PB6: 'IO6', PA5: 'IO7', IO2: 'IO7', IO4: 'IO5', IO5: 'IO6' };
		const pins = Object.fromEntries(target.pins.filter(p => roles[p.role]).map(p => [p.number, physical[roles[p.role]]]));
		const changed = await request('apply', { bindings: { ...original, [uid]: { profile: target.id, pins } }, remember: [] });
		assert.equal(changed.controllers[0].target, chip);
		h.local = readFileSync('../lab/debug-engines/' + key + '.bin');
		await bindImage(h);
		await h.control('snapshot');
		assert.equal(h.readings.file, 'test.bin', h.messages.join(' / '));
		assert.ok(h.readings.debugEnabled);
		await request('start');
		const step = await request('page_debug', { uid, op: 'step' });
		assert.equal(step.debug.pc, pc);
		await request('stop');
		await h.api().stop();
	});

	test('调试 · C3 面板、图页 MCP 与顶部运行互斥，停机后回到复位', async () => {
		const { h, sdk, board, writes } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const uid = board.mcu.uid;
		const before = writes();
		const status = await request('status');
		assert.equal(status.capabilities.pageDebug, true);
		assert.equal(status.controllers[0].debug, true);
		await request('firmware', { ref: board.mcu.ref, example: 'thermal' });
		await h.control('snapshot');
		assert.equal(h.readings.debugEnabled, true);
		const slot = h.readings.panels.indexOf(uid);
		assert.ok(slot >= 0);
		const send = (action, args) => sdk.sys_MessageBus.publish('prelude-control-v1', { type: 'transport', uid, slot, action, ...args });
		await send('debugStart');
		assert.equal(h.readings.debug?.pc, 0x40000000, h.messages.join(' / '));
		await request('start', {}, false);
		await send('runToPC', { address: 0x40001e91 });
		assert.equal(h.readings.debug.retired, 0);
		await send('instruction');
		assert.equal(h.readings.debug.pc, 0x40001e90);
		await send('debugStop');
		await request('start');
		await request('page_debug', { uid, op: 'step', frame: 'stale' }, false);
		await request('page_debug', { uid: 'stale', op: 'step' }, false);
		const reset = await request('page_debug', { uid, op: 'inspect' });
		assert.equal(reset.debug.pc, 0x40000000);
		const first = await request('page_debug', { uid, op: 'step' });
		assert.equal(first.debug.pc, 0x40001e90);
		await request('stop');
		await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' });
		await request('page_debug', { uid, op: 'step' }, false);
		await h.pull('SESSION_STOP', {});
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('集成包 · F103 虚拟转接用 HAL 固件经实际网络驱动温控灯', async () => {
		const { h, sdk, board, frames } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const uid = board.mcu.uid;
		const sensor = board.sensors[0].uid;
		const { rows, models } = await request('bindings');
		const original = Object.fromEntries(rows.map(r => [r.uid, r.choice]));
		assert.equal(models.find(m => m.target === 'stm32f103c8' && !m.virtual)?.pins.length, 48);
		const target = models.find(m => m.target === 'stm32f103c8' && m.virtual);
		const physical = Object.fromEntries(rows.find(r => r.uid === uid).pins.map(p => [p.name, p.number]));
		const roles = { VDD: '3V3', NRST: 'EN', EP: 'EP', GND: 'GND', PB7: 'IO5', PB6: 'IO6', PA5: 'IO7' };
		const pins = Object.fromEntries(target.pins.filter(p => roles[p.role]).map(p => [p.number, physical[roles[p.role]]]));
		const changed = await request('apply', { bindings: { ...original, [uid]: { profile: target.id, pins } }, remember: [] });
		assert.equal(changed.controllers[0].target, 'stm32f103c8');
		h.local = await zip.file('dist/thermal.bin').async('uint8array');
		await bindImage(h);
		assert.equal((await request('status')).controllers[0].file, null);
		h.local = await zip.file('dist/thermal-stm32f103.bin').async('uint8array');
		await bindImage(h);
		await h.control('snapshot');
		assert.equal(h.readings.file, 'test.bin');
		assert.equal(h.readings.us, 0);
		await request('firmware', { ref: board.mcu.ref, example: 'thermal' });
		await h.control('snapshot');
		assert.equal(h.readings.terminalNames[23], 'PB7');
		assert.equal(h.readings.terminalNames[22], 'PB6');
		assert.equal(h.readings.terminalNames[5], 'PA5');
		assert.ok(h.readings.debugEnabled);
		{
			await request('start');
			const inspect = await request('page_debug', { uid, op: 'inspect', address: 0x20000000 });
			assert.equal(inspect.debug.memory.bytes.length, 16);
			assert.equal(inspect.debug.pc, 0x0800039c);
			await request('page_debug', { uid, op: 'inspect', address: 0x40001000 }, false);
			const step = await request('page_debug', { uid, op: 'step' });
			assert.equal(step.debug.retired, 1);
			assert.equal(step.debug.pc, 0x08000398);
			await request('stop');
		}
		assert.equal(h.readings.phase, 'armed', h.messages.join(' / '));
		assert.equal(h.readings.us, 0);
		await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' });
		await h.control({ type: 'select', uid: sensor });
		for (const [temperature, lit] of [[30, true], [28, false], [30, true]]) {
			const before = h.readings.sensor.reads;
			await h.control({ type: 'input', uid: sensor, name: 'temperature', value: temperature });
			for (let n = 0; n < 180 && (h.readings.sensor.reads < before + 2 || h.readings.leds[0].lit !== lit); n++) {
				await h.tick();
				await h.control('snapshot');
			}
			assert.ok(h.readings.sensor.reads >= before + 2, h.messages.join(' / ') + JSON.stringify([h.readings.phase, h.readings.us]));
			assert.equal(h.readings.leds[0].lit, lit);
			assert.ok(Math.abs(h.readings.leds[0].ma - (lit ? 3.514 : 0)) < 0.005);
			assert.equal(Number(frames.at(-1)['Led-20'][0][1]) > 0, lit);
		}
		await h.api().stop();
	});

	test('集成包 · MCP 原位切 S3、手动导入、顶部启停、错接不应答、恢复 C3 配脚', async () => {
		const { h, sdk, board, writes, frames } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const uid = board.mcu.uid;
		const sensor = board.sensors[0].uid;
		const { rows, models } = await request('bindings');
		const original = Object.fromEntries(rows.map(r => [r.uid, r.choice]));
		await h.control({ type: 'firmware', action: 'map', slot: 0, uid });
		assert.equal(h.mapping?.selected, uid, h.messages.join(' / '));
		const target = models.find(m => m.target === 'esp32s3');
		assert.equal(target.architecture, 'Xtensa LX7');
		const ref = board.mcu.ref;
		const physical = Object.fromEntries(rows.find(r => r.uid === uid).pins.map(p => [p.name, p.number]));
		const roles = { VDD: '3V3', EN: 'EN', EP: 'EP', GND: 'GND', IO8: 'IO5', IO9: 'IO6', IO38: 'IO7' };
		const choice = () => ({
			profile: target.id,
			pins: Object.fromEntries(target.pins.filter(p => roles[p.role]).map(p => [p.number, physical[roles[p.role]]])),
		});
		const apply = () => request('apply', { bindings: { ...original, [uid]: choice() }, remember: [] });
		await request('firmware', { ref, example: 'thermal' });
		const before = writes();
		const switched = await apply();
		assert.equal(switched.controllers[0].target, 'esp32s3');
		assert.equal(switched.controllers[0].file, null);
		assert.equal(writes(), before + 1);
		await request('start', {}, false);
		h.local = await zip.file('dist/thermal.bin').async('uint8array');
		await bindImage(h);
		assert.equal((await request('status')).controllers[0].file, null);
		h.local = await zip.file('dist/thermal-s3.bin').async('uint8array');
		await bindImage(h);
		await h.control('snapshot');
		assert.equal(h.readings.file, 'test.bin', h.messages.join(' / '));
		assert.equal(h.readings.phase, 'armed');
		assert.equal(h.readings.us, 0);
		assert.equal(h.readings.substitute, true);
		assert.match(h.readings.firmwareHint, /ESP32-S3/);
		{
			assert.ok(h.readings.debugEnabled);
			await request('start');
			const inspect = await request('page_debug', { uid, core: 1, op: 'inspect' });
			assert.equal(inspect.debug.state, 'held');
			await request('page_debug', { uid, core: 2, op: 'step' }, false);
			const hit = await request('page_debug', { uid, op: 'runToPC', address: 0x40000457 });
			assert.equal(hit.debug.progress.executed, 2);
			assert.equal(hit.debug.pc, 0x40000457);
			await request('advance', { us: 10000 });
			const second = await request('page_debug', { uid, core: 1, op: 'step' });
			assert.equal(second.debug.progress.executed, 1);
			assert.ok(second.debug.retired > 0);
			await request('stop');
			const slot = h.readings.panels.indexOf(uid);
			assert.ok(slot >= 0);
			const send = (action, args) => sdk.sys_MessageBus.publish('prelude-control-v1', { type: 'transport', uid, slot, action, ...args });
			await send('debugStart');
			assert.equal(h.readings.debug?.cores[1].state, 'held', h.messages.join(' / '));
			await send('runToPC', { core: 0, address: 0x40000457 });
			assert.equal(h.readings.debug.cores[0].pc, 0x40000457);
			if (process.env.COSIM_DEBUG_CAPTURE)
				writeFileSync(process.env.COSIM_DEBUG_CAPTURE, JSON.stringify(h.readings));
			await send('instruction', { core: 1 });
			assert.equal(h.readings.debug.cores[1].retired, 0);
			assert.equal(h.readings.debug.cores[0].retired, 3);
			await send('debugStop');
		}
		assert.equal(h.readings.connections.pins.find(p => p.io === 38).pad, physical.IO7);
		assert.equal(h.readings.uart, '');
		await h.pull('SESSION_START', { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' });
		await h.control({ type: 'select', uid: sensor });
		assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
		for (const [value, lit] of [[22.5, false], [30, true], [28, false]])
			await checkThermalLamp(h, frames, sensor, value, lit, 38);
		await h.pull('SESSION_STOP', {});
		assert.equal(writes(), before + 1);

		// Swapping SDA and SCL in the mapping alone must break communication.
		[roles.IO8, roles.IO9] = [roles.IO9, roles.IO8];
		await apply();
		await request('firmware', { ref, example: 'thermal' });
		await request('start');
		await request('input', { ref: board.sensors[0].ref, name: 'temperature', value: 36 });
		const failed = await request('advance', { us: 150000 });
		assert.equal(failed.sensor.reads, 0);
		assert.equal(failed.leds[0].lit, false);
		assert.ok(!failed.uart.includes('THERMO: T='));
		await request('stop');
		const restored = (await request('bindings')).variants[uid][board.mcu.profile];
		assert.deepEqual(restored, original[uid]);
		const back = await request('apply', { bindings: { ...original, [uid]: restored }, remember: [] });
		assert.equal(back.controllers[0].target, 'esp32c3');
		assert.equal(back.controllers[0].file, null);
		assert.equal(writes(), before + 3);
		await h.api().stop();
	});

	test('双传感器 · 同一对引脚按 ADDR 分别读写，独立面板和导出记录', {
		skip: !process.env.COSIM_DOUBLE_BIN,
	}, async () => {
		const page = temperaturePage();
		const sensor = structuredClone(page.parts.find(p => p.uid === 'instance-U2'));
		sensor.uid = 'instance-TH6';
		sensor.pos[0] = 'TH6';
		sensor.pos[1] += 240;
		const c = structuredClone(page.components['instance-U2']);
		c.props.Designator = 'TH6';
		c.pinInfoMap[2].net = '3V3';
		for (const p of sensor.pos[3]) {
			p[2] += 240;
			const [n, , x, y] = p;
			const net = c.pinInfoMap[n].net;
			if (net === 'GND' || net === '3V3')
				page.wires.push([[x, y, x, y - 5], net]);
			else if (net)
				page.wires.find(([, key]) => key === net)[0].push(320, y, x, y);
		}
		page.parts.push(sensor);
		page.components[sensor.uid] = c;
		const { h, sdk, writes } = await paired(page);
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const before = writes();
		for (const ref of ['U2', 'TH6'])
			await request('open', { ref });
		await h.control('snapshot');
		assert.equal(h.readings.sensor, null);
		assert.deepEqual(h.readings.sensors.map(s => s.ref).sort(), ['TH6', 'U2']);
		assert.equal(h.windows.size, 3);
		assert.deepEqual(h.readings.busConnections.map(b => b.address).sort(), [68, 69]);
		h.local = readFileSync(process.env.COSIM_DOUBLE_BIN);
		await bindImage(h, 'local');
		await request('start');
		await request('input', { ref: 'U2', name: 'temperature', value: 21.5 });
		await request('input', { ref: 'TH6', name: 'temperature', value: 37.5 });
		const result = await request('advance', { us: 180000 });
		assert.equal(result.sensor, null);
		assert.ok(result.sensors.every(s => s.reads >= 1));
		assert.match(result.uart, /0x44 t=21.50 rh=45.00 CRC=ok/);
		assert.match(result.uart, /0x45 t=37.50 rh=45.00 CRC=ok/);
		await request('input', { ref: 'TH6', name: 'humidity', value: 60.5 });
		const next = await request('advance', { us: 150000 });
		assert.match(next.uart, /0x45 t=37.50 rh=60.50 CRC=ok/);
		assert.doesNotMatch(next.uart, /0x44 t=37|0x44 .*rh=60|CRC error/);
		await request('stop');
		await h.control('snapshot');
		let rows;
		sdk.sys_FileSystem.saveFile = async (blob) => {
			rows = (await blob.text()).trim().split('\n').map(line => JSON.parse(line));
		};
		await h.control({ type: 'export', format: 'jsonl', startedAt: h.readings.startedAt });
		const records = rows.filter(s => s.type === 'model_input');
		assert.equal(records.filter(s => s.ref === 'U2').at(-1).values.temperature, 21.5);
		assert.equal(records.filter(s => s.ref === 'TH6').at(-1).values.humidity, 60.5);
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('MCP 启动前拒绝图上显式为空的值，包括旧版逻辑分析仪，不在运行时修图', async () => {
		const { h, sdk, parts, writes } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		await placeMeter({ h, parts });
		const a = [...parts.values()].find(p => p.Designator === 'LA1');
		assert.ok(a.OtherProperty.Value);
		const request = rpcFor(h, sdk);
		assert.equal((await request('status')).capabilities.preflight, true);
		const before = writes();
		const check = await request('preflight');
		assert.equal(check.nativeErc, 'not-run');
		assert.equal(check.ok, true);
		assert.equal(check.analyzer, 'LA1');
		await request('preflight', { frame: 'other' }, false);
		a.OtherProperty.Value = '  ';
		const blank = await request('preflight');
		assert.equal(blank.ok, false);
		assert.deepEqual(blank.issues, [{ code: 'empty-value', ref: 'LA1', property: 'Value' }]);
		await request('firmware', { example: 'thermal' });
		a.OtherProperty.Value = '';
		await request('start', {}, false);
		assert.equal((await request('status')).running, false);
		assert.equal(a.OtherProperty.Value, '');
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('宿主 ERC 拦下开始前，主控面板定位当前页空值，改正后保留固件且不写图', async () => {
		const { h, board, sdk, parts, writes } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		await placeMeter({ h, parts });
		const a = [...parts.values()].find(p => p.Designator === 'LA1');
		const expected = a.OtherProperty.Value;
		const request = rpcFor(h, sdk);
		await request('firmware', { example: 'thermal' });
		const before = writes();
		const cp = sdk.sch_PrimitiveComponent;
		cp.getAllPrimitiveId = () => ['destination'];
		const all = cp.getAll;
		let full = 0;
		cp.getAll = (...args) => {
			full++;
			return all(...args);
		};
		a.OtherProperty.Value = '  ';
		await request('open', { ref: board.mcu.ref });
		await h.control('snapshot');
		assert.deepEqual(h.readings.emptyValues, ['LA1']);
		assert.equal(h.readings.phase, 'armed');
		assert.ok(h.readings.file);
		const file = h.readings.file;
		h.edit('modify');
		await bindImage(h, 'thermalDemo');
		await h.control('snapshot');
		assert.deepEqual(h.readings.emptyValues, ['LA1']);
		assert.equal(h.readings.file, file);
		assert.equal(a.OtherProperty.Value, '  ');
		a.OtherProperty.Value = expected;
		h.edit('modify');
		await h.tick();
		await h.control('snapshot');
		assert.deepEqual(h.readings.emptyValues, []);
		assert.equal(h.readings.file, file);
		assert.equal((await request('status')).hostActive, false);
		assert.equal(writes(), before);
		const afterEdit = full;
		await h.tick();
		await h.tick();
		assert.equal(full, afterEdit, '没有编辑时待机无需重复拉取器件列表');
		await h.api().stop();
	});

	test('MCP 继承面板负载，验收期间改变阻值不污染下一轮，读数满足支路电流', async () => {
		const { h, sdk, board, writes } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const before = writes();
		await request('firmware', { example: 'thermal' });
		await request('open', { ref: 'R3' });
		await h.control('snapshot');
		const uid = board.resistors.find(r => r.ref === 'R3').uid;
		await h.control({ type: 'electrical', uid, slot: h.readings.panels.indexOf(uid), value: 470 });
		const load = state => state.loads.find(l => l.ref === 'R3');
		assert.equal(load(await request('start')).r, 470);
		await request('input', { ref: board.sensors[0].ref, name: 'temperature', value: 30 });
		const hot = await request('advance', { us: 180000 });
		const current = state => state.leds.find(l => l.ref === 'LED1').ma;
		// This image leaves the internal 45 kΩ pull-up enabled in parallel
		// with the 30 Ω output stage. The LED contributes another 10 Ω.
		const expectedMA = ohms => 1300 / (ohms + 10 + 1 / (1 / 30 + 1 / 45000));
		assert.ok(Math.abs(current(hot) - expectedMA(470)) < 0.00001);
		await request('input', { ref: 'R3', name: 'ohms', value: 0 }, false);
		await request('input', { ref: 'R3', name: 'temperature', value: 330 }, false);
		const changed = await request('input', { ref: 'R3', name: 'ohms', value: 1000 });
		assert.equal(changed.us, hot.us);
		assert.equal(load(changed).ma, null);
		const next = await request('advance', { us: 10 });
		assert.ok(Math.abs(current(next) - expectedMA(1000)) < 0.00001);
		const led = next.branches.find(b => b.ref === 'LED1');
		assert.ok(Math.abs(led.ma - Math.abs(load(next).ma)) < 0.00001);
		assert.ok(Math.abs(led.drop + Math.abs(load(next).drop) - next.pins.find(p => p.io === 7).volts) < 0.00001);
		await request('stop');
		assert.equal(load(await request('start')).r, 470);
		await request('stop');
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('MCP 固件分块中断或镜像无效不会清掉原绑定，未传完禁止用旧镜像验收', async () => {
		const { h, sdk, writes } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const before = writes();
		const saved = await request('firmware', { example: 'thermal' });
		await request('firmware', { example: 'bad' }, false);
		const first = { offset: 0, name: 'other.bin', size: 2, hex: 'ab' };
		await request('firmware', { ...first, hex: 'abc' }, false);
		assert.equal((await request('status')).file, saved.name);
		await request('firmware', first);
		const pending = await request('status');
		assert.equal(pending.file, saved.name);
		assert.equal(pending.upload.next, 1);
		assert.equal(pending.upload.uid, saved.uid);
		await request('start', {}, false);
		await request('firmware', { ...first, offset: 1, hex: 'cd' }, false);
		assert.equal((await request('status')).file, saved.name);
		await request('firmware', first);
		await request('stop');
		assert.equal((await request('status')).upload, undefined);
		await request('start');
		const result = await request('advance', { us: 160000 });
		assert.match(result.uart, /THERMO/);
		await request('stop');
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('双主控 · 整图转换、分别绑定同名固件、一次启动、两路负载、按芯片导出', {
		skip: !(process.env.COSIM_TX_BIN && process.env.COSIM_RX_BIN),
	}, async () => {
		const { h, sdk, board, parts, writes, frames } = await paired(dualBoard());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const before = writes();
		const request = rpcFor(h, sdk);
		const { controllers } = await request('status');
		assert.deepEqual(controllers.map(c => c.ref).sort(), ['IC8', 'U9']);
		const tx = controllers.find(c => c.ref === 'U9');
		const rx = controllers.find(c => c.ref === 'IC8');
		const data = readFileSync(process.env.COSIM_TX_BIN);
		const start = { name: 'test.bin', offset: 0, size: data.length, hex: data.subarray(0, 48).toString('hex') };
		const tail = { ...start, offset: 48, hex: data.subarray(48).toString('hex') };
		await request('firmware', start, false);
		await request('firmware', { ...start, ref: tx.ref, uid: rx.uid }, false);
		assert.equal((await request('firmware', { ...start, ref: tx.ref })).next, tail.offset);
		await request('firmware', { ...tail, uid: rx.uid }, false);
		assert.equal((await request('firmware', { ...tail, uid: tx.uid })).ref, tx.ref);
		await request('start', {}, false);
		for (const { ref } of controllers)
			await request('open', { ref });
		await h.control('snapshot');
		const panels = h.readings.panels;
		assert.deepEqual([...panels].sort(), [rx.uid, tx.uid].sort());
		assert.equal(h.windows.size, 2);
		h.local = readFileSync(process.env.COSIM_RX_BIN);
		const slot = panels.indexOf(rx.uid);
		await h.control({ type: 'firmware', action: 'local', slot, uid: rx.uid });
		const ready = await request('status');
		assert.ok(ready.controllers.every(c => c.file === 'test.bin'), JSON.stringify([ready, h.messages]));
		await request('start');
		const pin = (result, id, io) => result.controllers.find(c => c.uid === id).pins.find(p => p.io === io);
		for (const [us, mirror, long] of [[390, true, false], [90, false, false], [270, true, true], [100, false, false]]) {
			await request('advance', { us });
			const result = await request('result');
			assert.equal(result.pins, undefined);
			assert.equal(result.controllers.length, 2);
			assert.equal(pin(result, rx.uid, 6).high, mirror);
			assert.equal(pin(result, rx.uid, 7).high, mirror);
			assert.equal(pin(result, rx.uid, 4).high, long);
			assert.equal(result.leds.find(l => l.ref === 'D3').lit, mirror);
			assert.equal(result.leds.find(l => l.ref === 'D7').lit, long);
			const ma = mirror ? 3300 / 11030 : 0;
			assert.ok(Math.abs(pin(result, tx.uid, 5).ma - ma) < 1e-5);
			assert.ok(Math.abs(pin(result, rx.uid, 6).volts - ma * 10) < 1e-5);
			assert.ok(Math.abs(result.loads.find(l => l.ref === 'R1').ma - ma) < 1e-5);
		}
		await request('stop');
		assert.equal(frames.length, 0);
		await h.control('snapshot');
		assert.ok(h.readings.controllers.every(c => c.previous));
		const files = [];
		sdk.sys_FileSystem.saveFile = async (blob, name) => files.push({ name, records: (await blob.text()).trim().split('\n').map(line => JSON.parse(line)) });
		for (const { uid, ref } of controllers) {
			await h.control({ type: 'export', format: 'jsonl', startedAt: h.readings.startedAt, slot: panels.indexOf(uid) });
			const { name, records } = files.at(-1);
			assert.ok(name.startsWith(`esp-log-${ref}-`));
			assert.deepEqual(records[0].controller, { uid, ref });
			const events = records.filter(e => e.type === 'solver_sample');
			assert.ok(events.some(e => e.pins[ref === 'U9' ? 5 : 7]?.volts > 3.1));
			assert.ok(events.every(e => !e.pins[ref === 'U9' ? 7 : 5]));
		}
		// Put the only live probe at the second MCU's input. The extra XML
		// channel on the far side of the divider must not be forwarded.
		const { body } = await import('../../src/registry.ts');
		const receiver = board.parts.find(p => p.uid === rx.uid).pins.find(p => p.number === '5');
		const getPins = sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId;
		parts.set('rxTip', { PrimitiveId: 'rxTip', ComponentType: 'part', Designator: 'PRV6', OtherProperty: { 'Sim Model': body('probe').uuid, 'Sim Model Title': 'PRV' } });
		sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId = id => id === 'rxTip' ? [wrap({ PinNumber: '1', X: receiver.x, Y: receiver.y })] : getPins(id);
		const resistors = [...parts.values()].filter(p => p.OtherProperty['Sim Model Title'] === 'Resistor');
		const r1 = resistors.findIndex(p => p.Designator === 'R1');
		assert.ok(r1 >= 0);
		const netlist = `${board.leds.map((_, i) => `<item itemtype="Led" CircId="Led-${20 + i}"/>`).join('')
			+ resistors.map((p, i) => `<item itemtype="Resistor" CircId="Resistor-${i}" Resistance="${p.OtherProperty.Value}"/>`).join('')
		}<item itemtype="Probe" CircId="Probe-6" voltMes="Resistor-${r1}-rPin"/><item itemtype="Probe" CircId="Probe-7" voltMes="Resistor-${r1}-lPin"/>`;
		await h.pull('SESSION_START', { netlist });
		for (let i = 0; i < 60 && (await request('status')).hostClock?.us < 500; i++)
			await h.tick();
		await h.pull('SESSION_PAUSE', {});
		const now = h.readings.us;
		assert.ok(now > 0 && h.readings.hostActive, h.messages.join(' / '));
		const trace = frames.flatMap(f => f[`Probe-6-Resistor-${r1}-rPin`] ?? []);
		assert.ok(trace.some(([, volts]) => Math.abs(volts - 33000 / 11030) < 1e-5));
		assert.ok(frames.every(f => !f[`Probe-7-Resistor-${r1}-lPin`]));
		await h.api().step();
		assert.ok(Math.abs(h.readings.us - now - 10) < 1e-6);
		await h.pull('SESSION_STOP', {});
		assert.ok(frames.length);
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('顶部启动使用唯一 SDK 定时器，暂停撤销旧回调，时间停滞不得报为运行', async (t) => {
		const { h, sdk, writes } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const request = rpcFor(h, sdk);
		const before = writes();
		const timers = new Map();
		sdk.sys_Timer = {
			setIntervalTimer(key, ms, cb) {
				assert.equal(ms, 20);
				assert.equal(timers.size, 0);
				timers.set(key, cb);
				return true;
			},
			clearIntervalTimer(key) { return timers.delete(key); },
		};
		await request('firmware', { example: 'thermal' });
		assert.equal(timers.size, 0);
		const netlist = '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>';
		await h.pull('SESSION_START', { netlist });
		assert.equal(timers.size, 1);
		const first = [...timers.values()][0];
		assert.equal((await request('status')).hostClock.phase, 'starting');
		const now = Date.now();
		const wall = t.mock.method(Date, 'now', () => now + 4000);
		assert.equal((await request('status')).hostClock.phase, 'stalled');
		await h.control('snapshot');
		assert.ok(h.readings.stalled);
		assert.equal(h.readings.us, 0);
		wall.mock.restore();
		const cp = sdk.sch_PrimitiveComponent;
		const fullRead = cp.getAll;
		let frameChecks = 0;
		cp.getAllPrimitiveId = (kind, all) => {
			assert.equal(kind, 'sheet');
			assert.equal(all, false);
			frameChecks++;
			return ['destination'];
		};
		cp.getAll = () => {
			throw new Error('电路推进不能重复读取所有图元');
		};
		await Promise.all([first(), first(), first()]);
		assert.ok(frameChecks >= 2, '执行前和发布原生灯体帧前均检查图框');
		cp.getAll = fullRead;
		const last = (await request('status')).hostClock;
		assert.equal(last.phase, 'running');
		assert.ok(last.us > 0 && last.us <= 2560, '重入回调不重复推进');
		await h.pull('SESSION_PAUSE', {});
		assert.equal(timers.size, 0);
		await first();
		assert.equal((await request('status')).hostClock.us, last.us);
		await h.pull('SESSION_RESUME', {});
		assert.equal(timers.size, 1);
		await first();
		assert.equal((await request('status')).hostClock.us, last.us);
		const second = [...timers.values()][0];
		await second();
		assert.ok((await request('status')).hostClock.us > last.us);
		await h.pull('SESSION_STOP', {});
		await second();
		assert.equal(timers.size, 0);
		assert.equal((await request('status')).hostActive, false);
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('MCP 私有消息 · 校验图框，独立时钟验收温控灯，顶部启动不抢占验收', async () => {
		// paired() activates the integrated entry in the startup context,
		// then dispatches conversion in a separate menu context.
		const { h, sdk, board, writes, frames } = await paired(thermalPage());
		h.doc = { documentType: 9, tabId: 'sim@project' };
		const before = writes();
		const frame = 'destination';
		const request = rpcFor(h, sdk, frame);
		const status = await request('status');
		assert.equal(status.project, 'project');
		assert.equal(status.frame, frame);
		assert.equal(status.page, 'paired');
		assert.equal(status.running, false);
		await request('firmware', { frame: 'other', example: 'thermal' }, false);
		const { rows, models } = await request('bindings');
		const sensor = board.sensors[0];
		assert.equal(rows.find(r => r.uid === sensor.uid)?.choice?.profile, sensor.profile);
		assert.equal(models.find(m => m.id === sensor.profile)?.category, 'sensor');
		await request('firmware', { example: 'thermal' });
		assert.equal((await request('status')).running, false);
		await request('start', { paused: true });
		await request('advance', { frame: 'other', us: 100 }, false);
		const initial = await request('result');
		assert.equal(initial.mode, 'unified');
		assert.equal(initial.clock, 'unified');
		assert.equal(initial.state, 'paused');
		assert.ok(initial.runId);
		assert.ok(initial.sampleSeq >= 1);
		assert.equal(initial.nativeErc, 'not-run');
		assert.equal(initial.us, 0);
		const runId = initial.runId;
		let sampleSeq = initial.sampleSeq;
		let reads = initial.sensor.reads;
		let us = 0;
		for (const [value, lit] of [[22.5, false], [30, true], [28, false]]) {
			await request('input', { runId, ref: sensor.ref, name: 'temperature', value });
			const stepped = await request('advance', { runId, us: 200000 });
			us += 200000;
			assert.equal(stepped.advancedUs, 200000);
			assert.ok(stepped.sampleSeq > sampleSeq);
			sampleSeq = stepped.sampleSeq;
			await h.tick();
			const result = await request('result', { runId });
			assert.equal(result.runId, runId);
			assert.equal(result.us, us);
			assert.ok(result.sensor.reads > reads);
			reads = result.sensor.reads;
			assert.ok(result.uart.includes(`THERMO: T=${value.toFixed(2)} C GPIO7=${Number(lit)} LED=${lit ? 'ON' : 'OFF'}`));
			const pin = result.pins.find(p => p.io === 7);
			const lamp = result.leds.find(p => p.ref === board.leds[0].ref);
			assert.equal(pin.high, lit);
			assert.equal(lamp.lit, lit);
			assert.ok(Math.abs(pin.volts - (lit ? 3.195 : 0)) < 0.005);
			assert.ok(Math.abs(lamp.ma - (lit ? 3.514 : 0)) < 0.005);
		}
		// Changing load resistance while paused immediately settles real LED current (0 us step).
		const resOn = await request('input', { runId, ref: sensor.ref, name: 'temperature', value: 30 });
		assert.ok(resOn.runId === runId);
		await request('advance', { runId, us: 200000 });
		us += 200000;
		const beforeR = await request('result', { runId });
		const ledRef = board.leds[0].ref;
		const rRef = board.resistors.find(r => r.ohms === 330)?.ref;
		if (rRef) {
			const settled = await request('input', { runId, ref: rRef, name: 'ohms', value: 1000 });
			assert.equal(settled.us, beforeR.us);
			assert.ok(settled.sampleSeq > beforeR.sampleSeq);
			const lamp1k = settled.leds.find(p => p.ref === ledRef);
			assert.ok(lamp1k.lit && lamp1k.ma > 1.0 && lamp1k.ma < 1.5);
			const restoredR = await request('input', { runId, ref: rRef, name: 'ohms', value: 330 });
			const lamp330 = restoredR.leds.find(p => p.ref === ledRef);
			assert.ok(Math.abs(lamp330.ma - 3.514) < 0.01);
		}
		// Stale runId rejected on pause/stop.
		await request('pause', { runId: 'stale-run' }, false);
		await request('stop', { runId: 'stale-run' }, false);
		// Legacy v1 status is read-only; v1 write is rejected with protocol_mismatch.
		const bus = sdk.sys_MessageBus;
		const v1Replies = [];
		const v1Task = bus.subscribe('prelude-reply-v1', r => v1Replies.push(r));
		try {
			await bus.publish('prelude-request-v1', { id: 'v1-s', method: 'status', params: {} });
			await bus.publish('prelude-request-v1', { id: 'v1-w', method: 'start', params: { frame } });
			for (let i = 0; v1Replies.length < 2 && i < 100; i++) await new Promise(resolve => setImmediate(resolve));
			assert.equal(v1Replies.length, 2);
			assert.equal(v1Replies[0].ok, true);
			assert.equal(v1Replies[0].data.writeBlocked, true);
			assert.equal(v1Replies[1].ok, false);
			assert.equal(v1Replies[1].code, 'protocol_mismatch');
		}
		finally {
			v1Task.cancel();
		}
		// Host SESSION_START while already running keeps the same unified runId without resetting.
		const hostStart = { netlist: '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>' };
		await h.pull('SESSION_START', hostStart);
		assert.equal((await request('status')).runId, runId);
		assert.equal((await request('result', { runId })).us, us);
		// Resume -> tick -> pause -> stop using unified runId.
		await request('resume', { runId });
		await h.tick();
		const runningRes = await request('result', { runId });
		assert.ok(runningRes.us > us);
		await request('pause', { runId });
		const pausedUs = (await request('result', { runId })).us;
		await h.tick();
		assert.equal((await request('result', { runId })).us, pausedUs);
		await request('stop', { runId });
		assert.equal((await request('status')).running, false);
		assert.equal((await request('status')).state, 'idle');
		assert.equal(frames.length, 0, '未获原生独占确认时不能向顶部仿真发送原生波形');
		await request('advance', { us: 100 }, false);
		// Host-started unified session also responds to MCP status/result/pause.
		await h.pull('SESSION_START', hostStart);
		const hostStatus = await request('status');
		assert.equal(hostStatus.hostActive, true);
		assert.ok(hostStatus.runId);
		const firstHost = await request('result', { runId: hostStatus.runId });
		assert.equal(firstHost.clock, 'unified');
		assert.equal(firstHost.mode, 'unified');
		await h.tick();
		const next = await request('status');
		assert.equal(next.hostClock.phase, 'running');
		assert.ok(next.hostClock.us > firstHost.us);
		await h.pull('SESSION_PAUSE', {});
		assert.equal((await request('result', { runId: hostStatus.runId })).paused, true);
		await h.tick();
		assert.equal((await request('result', { runId: hostStatus.runId })).us, next.hostClock.us);
		await request('advance', { runId: hostStatus.runId, us: 100 }, false);
		assert.equal((await request('start')).idempotent, true);
		await h.pull('SESSION_STOP', {});
		assert.equal((await request('status')).hostActive, false);
		assert.equal(writes(), before);
		await h.api().stop();
	});

	test('原理图先确认未知主控和传感器，确认前零写入，映射实际脚号后导入温控固件并回读绑定', async () => {
		const page = thermalPage();
		const { h, sdk, board, parts, wires, frames, writes, bindings } = await paired(page, (source, original) => {
			const manual = {};
			for (const [part, prefix] of [[original.mcu, 'P'], [original.sensors[0], 'S']]) {
				const { uid, ref, profile } = part;
				const symbol = source.parts.find(p => p.uid === uid);
				const pins = {};
				const pinInfoMap = {};
				// Keep every net and coordinate. Shuffle the physical order and
				// use neither the catalogue's pad numbers nor its signal names.
				for (const pad of symbol.pos[3].reverse()) {
					const old = Object.values(source.components[uid].pinInfoMap).find(q => String(q.number) === String(pad[0]));
					const number = `${prefix}${11 + 3 * Number(old.number)}`;
					const name = `PAD_${number}`;
					pins[old.number] = number;
					pinInfoMap[number] = { number, name, net: old.net };
					pad[0] = number;
					pad[1] = name;
				}
				source.components[uid] = { props: { Designator: ref, Device: `device-${uid}`, Symbol: `symbol-${uid}`, FootprintName: `LAB-${prefix}` }, pinInfoMap };
				manual[uid] = { profile, pins };
			}
			source.parts.push({ uid: 'unused', pos: ['TP77', -120, 300, [['Z4', 'NC', -110, 300]]] });
			source.components.unused = {
				props: { Designator: 'TP77', Device: 'custom-test-pad', Symbol: 'pad-outline' },
				pinInfoMap: { Z4: { number: 'Z4', name: 'NC', net: '' } },
			};
			manual.unused = { profile: 'ignore', pins: {} };
			return manual;
		});
		const mcu = board.mcu.uid;
		const sensor = board.sensors[0].uid;
		const byUid = uid => [...parts.values()].find(p => p.OtherProperty.CosimUID === uid);
		const netlist = '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>';
		assert.equal(h.window?.path, '/iframe/bindings.html', h.messages.join(' / '));
		assert.equal(parts.size, 0);
		assert.equal(wires.size, 0);
		assert.equal(h.doc.documentType, 1);
		assert.equal(h.mapping.selected, mcu);
		const send = command => sdk.sys_MessageBus.publish('prelude-map-control-v1', command);
		await send({ type: 'snapshot' });
		const { token, rows, models } = h.mapping;
		assert.deepEqual(rows.filter(r => r.origin === 'unbound').map(r => r.uid).sort(), [mcu, sensor, 'unused'].sort());
		for (const uid of [mcu, sensor]) {
			const row = rows.find(r => r.uid === uid);
			assert.equal(row.mpn, '');
			assert.match(row.footprint, /^LAB-/);
			assert.ok(models.some(m => m.id === bindings[uid].profile));
		}
		const mapped = Object.fromEntries(rows.map(r => [r.uid, bindings[r.uid] ?? r.choice]));
		assert.equal(mapped[mcu].pins[6], 'P29');
		assert.equal(mapped[sensor].pins[1], 'S14');
		const before = writes();
		assert.equal(h.readings, undefined);
		assert.equal(frames.length, 0);
		const missing = structuredClone(mapped);
		delete missing[mcu].pins[6];
		await send({ type: 'apply', token, bindings: missing, remember: [] });
		assert.match(h.mapping.error, /已接线引脚未映射.*P29/);
		assert.equal(writes(), before);
		assert.equal(parts.size, 0);
		await send({ type: 'snapshot' });
		const apply = send({ type: 'apply', token, bindings: mapped, remember: [sensor] });
		for (let i = 0; i < 50 && h.doc; i++) await new Promise(resolve => setImmediate(resolve));
		if (!h.doc) h.tick();
		await apply;
		assert.ok(!h.mapping.error, h.mapping.error);
		assert.ok(!h.windows.has('cosimBindings'));
		assert.equal(h.readings.phase, 'empty');
		assert.ok([...parts.values()].every(p => !p.OtherProperty.CosimDraft));
		assert.equal(byUid('unused').OtherProperty['Cosim Runtime'], 'OPEN');
		assert.equal(byUid(mcu).Component.uuid, page.components[mcu].props.Device);
		assert.equal(byUid(sensor).Symbol.uuid, page.components[sensor].props.Symbol);
		const { unpack } = await import('../../src/native.ts');
		assert.deepEqual(unpack(byUid(mcu).OtherProperty).bindings, mapped);
		const applied = writes();
		await h.api().trace();
		h.local = await zip.file('dist/thermal.bin').async('uint8array');
		await bindImage(h);
		assert.equal(h.readings.file, 'test.bin');
		assert.equal(h.readings.phase, 'armed');
		assert.equal(h.readings.us, 0);
		await h.pull('SESSION_START', { netlist });
		await h.control({ type: 'select', uid: sensor });
		assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
		await checkThermalLamp(h, frames, sensor, 22.5, false);
		await checkThermalLamp(h, frames, sensor, 32, true);
		await h.pull('SESSION_STOP', {});
		await h.api().mapDevices();
		assert.notEqual(h.mapping.token, token);
		assert.deepEqual(h.mapping.remembered, [sensor]);
		for (const uid of [mcu, sensor, 'unused']) {
			const restored = h.mapping.rows.find(r => r.uid === uid);
			assert.equal(restored.origin, 'manual');
			assert.deepEqual(restored.choice, mapped[uid]);
		}
		assert.equal(writes(), applied);
		await h.api().stop();
	});

	test('本地集成顶部启动 SHT31 固件，读回设置的温度并采集总线', async () => {
		const context = await paired(temperaturePage());
		const { h, writes } = context;
		const initial = writes();
		await bindImage(h, 'sensorDemo');
		await h.control({ type: 'select', uid: 'instance-U2' });
		await h.control({ type: 'input', uid: 'instance-U2', name: 'temperature', value: 30.5 });
		const la = await placeMeter(context, 'LA1', ['GND', 'SDA', 'SCL']);
		await pickMeter(h, la.PrimitiveId);
		assert.equal(h.analyzerOnly.analyzer.clips.length, 3, h.messages.join(' / '));
		assert.equal(writes(), initial);
		const begin = writes();
		assert.ok(zip.file('dist/analyzer-1.html'));
		assert.equal(h.window.path, '/dist/analyzer-1.html');
		await h.control({ type: 'acquisition', slot: 1, duration: 50 });
		assert.equal(h.analyzerOnly.analyzer.armed, 50);
		await h.pull('SESSION_START', { netlist: '<circuit/>' });
		for (let i = 0; i < 100 && !h.readings.uart.includes('t=30.50'); i++) {
			await h.tick();
			await h.control('snapshot');
		}
		assert.match(h.readings.uart, /t=30.50/);
		assert.ok(h.readings.sensor.reads > 0);
		assert.equal(h.readings.scope.frames.length, 0);
		await h.pull('SESSION_PAUSE', {});
		const us = h.readings.us;
		await h.tick();
		await h.control('snapshot');
		assert.equal(h.readings.us, us);
		assert.ok(!h.analyzerOnly.analyzer.segment.done);
		await h.pull('SESSION_RESUME', {});
		for (let i = 0; i < 20 && !h.analyzerOnly.analyzer.segment.done; i++) {
			await h.tick();
			await h.control('snapshot');
		}
		const { id, count, start, end, done } = h.analyzerOnly.analyzer.segment;
		assert.ok(done && count > 200);
		assert.equal(end - start, 50e9);
		const startedAt = h.readings.startedAt;
		await h.control({ type: 'segment', id, startedAt, slot: 1, index: 0 });
		assert.equal(h.segment.rows.length, count);
		assert.ok(h.segment.rows.some(row => row[1] > 3.29 && row[2] < 0.011));
		assert.ok(h.segment.rows.some(row => row[1] < 0.011 && row[2] > 3.29));
		const fn = (await zip.file('dist/analyzer-1.html').async('string')).split('<script id="decoders">')[1].split('</script>')[0];
		const decode = compileFunction(`${fn}\nreturn decode;`)();
		const opts = { threshold: 1.65, x: 1, y: 2 };
		assert.equal(decode(h.segment.rows, end, opts).length, 0);
		const frames = decode(h.segment.rows, end, { ...opts, protocol: 'i2c' });
		assert.equal(frames[0].data, '24 00');
		assert.equal(frames[1].data, '6E 72 23 73 33 01');
		assert.equal(frames[1].check, 'A A A A A A N');
		assert.ok(!decode(h.segment.rows, end, { ...opts, protocol: 'i2c', x: 2, y: 1 }).some(f => f.data === frames[1].data));
		assert.equal(decode(h.segment.rows, end, { ...opts, protocol: 'i2c', threshold: 3.4 }).length, 0);
		const files = [];
		h.sdk.sys_FileSystem.saveFile = async (blob, name) => files.push({ name, content: await blob.text() });
		await h.pull('SESSION_STOP', {});
		await h.control({ type: 'vcd', id, startedAt, slot: 1, threshold: 1.65 });
		assert.ok(files[0].content.endsWith('#50000000000\n'));
		await h.control({ type: 'export', format: 'jsonl', startedAt });
		assert.match(files[1].content, /raw-voltage-probes-only/);
		assert.doesNotMatch(files[0].content, /SDA|SCL|I2C/);
		await h.control({ type: 'csv', id, startedAt, slot: 1 });
		assert.match(files[2].content, /^time_ps,D0_V,D1_V/);
		assert.equal(writes(), begin);
		await h.api().stop();
	});

	test('兼容测试不会接管未配对的普通电路', async () => {
		const { h, parts, frames } = await paired(snapshot());
		for (const part of parts.values())
			delete part.OtherProperty.CosimPageV2;
		try {
			await h.pull('SESSION_START', { netlist: '<circuit/>' });
			await h.tick();
			await h.pull('SESSION_PAUSE', {});
			assert.equal(frames.length, 0);
			assert.equal(h.readings.phase, 'empty');
		}
		finally {
			await h.pull('SESSION_STOP', {});
			await h.api().stop();
		}
	});
}

if (compat && process.env.COSIM_GPIO_XML && process.env.COSIM_GPIO_BIN) {
	test('本地集成原生示波器与电压探针保留原始采样，顶部启停控制 SHT31 和固件', async () => {
		const { body } = await import('../../src/registry.ts');
		const page = process.env.COSIM_SHT_PAGE ? JSON.parse(readFileSync(process.env.COSIM_SHT_PAGE)).value : temperaturePage();
		// The saved PRV and scope tips touch the first resistor on GPIO6.
		if (!process.env.COSIM_SHT_PAGE)
			[page.parts[2], page.parts[3]] = [page.parts[3], page.parts[2]];
		const { h, sdk, parts, frames, writes } = await paired(page);
		const getPins = sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId;
		const signal = page.parts.find(p => p.pos[0] === (process.env.COSIM_SHT_PAGE ? 'R1' : 'R2')).pos[3].find(p => p[0] === '2');
		parts.set('meter', { PrimitiveId: 'meter', ComponentType: 'part', Designator: 'PRV1', OtherProperty: { 'Sim Model': body('probe').uuid, 'Sim Model Title': 'PRV' } });
		sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId = id => id === 'meter' ? [wrap({ PinNumber: '1', X: signal[2], Y: signal[3] })] : getPins(id);
		const before = writes();
		const netlist = readFileSync(process.env.COSIM_GPIO_XML, 'utf8');
		h.local = readFileSync(process.env.COSIM_GPIO_BIN);
		await bindImage(h);
		assert.equal(frames.length, 0);
		await h.pull('SESSION_START', { netlist });
		assert.equal(h.readings.phase, 'running', h.messages.join(' / '));
		await h.tick();
		const [prv, osc] = Object.keys(frames[0]).filter(name => name.endsWith('Resistor-7-rPin'));
		assert.ok(prv && osc);
		const values = frames[0][prv];
		assert.deepEqual(values, frames[0][osc]);
		assert.ok(Math.abs(values[0][1] - 3.3) < 1e-6);
		for (let i = 0; i < 12 && !frames.some(f => f[prv].some(([, v]) => v < 0.01)); i++)
			await h.tick();
		const voltage = frames.flatMap(f => f[prv]);
		assert.ok(voltage.some(([, v]) => Math.abs(v - 0.00987) < 1e-5));
		assert.ok(voltage.every(([t], i) => !i || t > voltage[i - 1][0]));
		const clockFrames = frames.length;
		await h.pull('SESSION_PAUSE', {});
		await h.tick();
		assert.equal(frames.length, clockFrames);
		await h.api().step();
		assert.equal(frames.length, clockFrames + 1);
		assert.equal(frames.at(-1)[osc].at(-1)[0] - voltage.at(-1)[0], 10000000);
		await h.pull('SESSION_STOP', {});
		const start = frames.length;
		await bindImage(h, 'sensorDemo');
		await h.pull('SESSION_START', { netlist });
		for (let i = 0; i < 100; i++) {
			await h.tick();
			await h.control('snapshot');
			if (h.readings.sensor.reads > 0)
				break;
		}
		assert.ok(h.readings.sensor.reads > 0);
		assert.deepEqual(frames.at(-1)[prv], frames.at(-1)[osc]);
		assert.equal(frames[start][prv][0][0], 0);
		assert.equal(frames.at(-1)[prv].at(-1)[0], Math.round(h.readings.us * 1e6));
		const scl = frames.slice(start).flatMap(f => f[prv]);
		const rising = scl.filter(([, v], i) => i && v > 3 && scl[i - 1][1] < 0.1);
		assert.ok(rising.length >= 90);
		assert.ok(rising.filter(([t], i) => i && t - rising[i - 1][0] === 10000000).length >= 80);
		await h.pull('SESSION_STOP', {});
		if (process.env.COSIM_SENSOR_SCOPE_BIN) {
			h.local = readFileSync(process.env.COSIM_SENSOR_SCOPE_BIN);
			await bindImage(h);
			const base = frames.length;
			await h.pull('SESSION_START', { netlist });
			for (let i = 0; i < 100 && !h.readings.uart.includes('GPIO6 TEST=010101010101'); i++) {
				await h.tick();
				await h.control('snapshot');
			}
			assert.match(h.readings.uart, /SHT31 T=22\.50 H=45\.00 CRC=ok/);
			assert.match(h.readings.uart, /GPIO6 TEST=010101010101/);
			const samples = frames.slice(base).flatMap(packet => packet[osc].map(([, value]) => value));
			assert.ok(samples.some(v => v > 3.29) && samples.some(v => v < 0.011));
			await h.pull('SESSION_STOP', {});
		}
		assert.equal(writes(), before);
		await h.api().stop();
	});
}

test('多图页仪器引线可以移动，原接线、仪器端点和网络必须可核对', async () => {
	const { matchesMeterLeads } = await import('../../src/native.ts');
	const wire = { net: 'SCL', line: [0, 0, 0, 50, 0, 50, 60, 50] };
	const plus = { ...wire, line: [...wire.line, 0, 0, 0, -10, 20, -10, 0, -10] };
	const tips = ['20,-10'];
	assert.ok(matchesMeterLeads(wire, plus, tips));
	assert.ok(!matchesMeterLeads(wire, plus, ['20,10']));
	assert.ok(!matchesMeterLeads(wire, { ...plus, net: 'SDA' }, tips));
	assert.ok(!matchesMeterLeads(wire, { ...plus, line: plus.line.slice(4) }, tips));
	assert.ok(!matchesMeterLeads(wire, { ...plus, line: [...plus.line, 0, 0, 45, 0] }, tips));
});
