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
	assert.deepEqual(Object.keys(manifest.headerMenus), ['sch']);
	assert.deepEqual(manifest.headerMenus.sch.map(m => [m.id, m.title]), [['preludeSource', 'Prelude']]);
	assert.doesNotMatch(JSON.stringify(manifest.headerMenus), /嵌入式仿真|转换|转仿真|仿真页|SimulIDE|convertSheet|stageSheet/i);
	const entry = await zip.file('dist/index.js').async('string');
	assert.doesNotMatch(entry.replace(/\\u([\da-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), /嵌入式仿真/);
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
	let walks = 0;
	fs.getExtensionFile = async path => {
		if (path === 'dist/resources.json') walks++;
		return initial(path);
	};
	await Promise.all([api.selfCheck(), api.selfCheck()]);
	assert.equal(walks, 1);
	assert.match(h.messages.at(-1), /自检通过/);
	let report;
	fs.saveFile = async file => { report = JSON.parse(await file.text()); };
	fs.getExtensionFile = async path => path === 'dist/thermal.bin' ? new Blob(['bad']) : initial(path);
	await api.diagnose();
	assert.equal(report.ok, false);
	assert.deepEqual(report.issues, ['资源读取或校验失败 · thermal.bin']);
	assert.equal(typeof report.api.netlist, 'boolean');
	assert.equal(typeof report.api.controls, 'boolean');
	assert.equal(report.checked + 1, JSON.parse(await zip.file('dist/resources.json').async('string')).assets.length);
	assert.doesNotMatch(JSON.stringify(report), /parentProjectUuid|tabId|userName|password|clientId|firmwareSummary/);
	fs.getExtensionFile = async path => {
		if (path !== 'dist/resources.json') return initial(path);
		const lock = JSON.parse(await (await initial(path)).text());
		lock.assets = lock.assets.filter(item => item.id !== 'p4rev3.rom');
		return new Blob([JSON.stringify(lock)]);
	};
	const remove = sdk.dmt_EditorControl.removeIndicatorMarkers;
	delete sdk.dmt_EditorControl.removeIndicatorMarkers;
	await api.diagnose();
	assert.equal(report.ok, false);
	assert.ok(report.issues.includes('缺少登记 · p4rev3.rom'));
	assert.ok(report.issues.includes('宿主能力不可用 · markers'));
	sdk.dmt_EditorControl.removeIndicatorMarkers = remove;
	const lock = JSON.parse(await zip.file('dist/resources.json').async('string'));
	const panels = Object.keys(zip.files).filter(name => name.endsWith('.html'));
	assert.deepEqual(Object.keys(lock.panels).sort(), panels.sort());
	assert.equal(panels.length, 16 * 6 + 8 + 10 + 3);
	for (const name of panels) {
		const html = await zip.file(name).async('string');
		assert.equal(createHash('sha256').update(html).digest('hex'), lock.panels[name], name);
		assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i, name);
	}
	const serial = readFileSync('iframe/pid-serial.js', 'utf8');
	assert.ok(serial.trim() && (await zip.file('iframe/pid-device.html').async('string')).includes(`<script>${serial}</script>`));
	for (const name of ['static', 'transient', 'sweep', 'pwm', 'pid', 'plant', 'bus', 'report']) {
		const html = await zip.file('dist/analysis-' + name + '.html').async('string');
		assert.ok(html.includes(`const tool='${name}';`));
	}
	const missing = ['dist/panel-1.html', 'dist/log-15.html', 'iframe/clock.html', 'dist/analysis-pid.html'];
	const broken = ['iframe/firmware.html', 'dist/com-0.html', 'dist/mqtt-4.html', 'dist/scope-8.html',
		'dist/analyzer-12.html', 'iframe/pid-device.html', 'iframe/analysis.html', 'iframe/quick-probe.html', 'iframe/circuit-laws.html', 'dist/view-current.html'];
	delete lock.panels['dist/panel-2.html'];
	lock.panels['private-project.html'] = '0'.repeat(64);
	sdk.sys_Environment.getEditorCurrentVersion = () => 'private-project';
	fs.getExtensionFile = async path => {
		assert.doesNotMatch(path, /private-project/);
		if (path === 'dist/resources.json') return new Blob([JSON.stringify(lock)]);
		if (missing.includes(path)) throw Error('private-project');
		if (broken.includes(path)) return new Blob(['wrong body']);
		return initial(path);
	};
	await api.diagnose();
	assert.equal(report.ok, false);
	assert.equal(report.panelsChecked, panels.length - missing.length - broken.length - 1);
	for (const path of [...missing, ...broken]) assert.ok(report.issues.includes('面板缺失或损坏 · ' + path));
	assert.ok(report.issues.includes('面板摘要无效或缺少登记 · dist/panel-2.html'));
	assert.match(report.recovery, /重新导入/);
	assert.doesNotMatch(JSON.stringify(report), /private-project/);
	fs.getExtensionFile = initial;
	await api.diagnose();
	assert.equal(report.ok, true);
	assert.equal(report.panelsChecked, panels.length);
});

test('成包绑定面板在隔离窗口内可独立加载缩放脚本', async () => {
	const html = await zip.file('iframe/bindings.html').async('string');
	const grip = readFileSync('iframe/sizing.js', 'utf8');
	assert.ok(html.includes(`<script>${grip}</script>`), '绑定窗口必须内联 sizing.js');
	assert.doesNotMatch(html, /id="steps"|默认只保存当前实例/);
	assert.doesNotMatch(html, /\bsrc\s*=\s*["'][^"']*sizing\.js/i);
});

test('固件浮窗使用私有总线，只提供一个固件日志入口', async () => {
	const html = await zip.file('iframe/firmware.html').async('string');
	assert.doesNotMatch(html, /id="steps"|固件仿真步骤/);
	assert.doesNotMatch(html, /aria-controls="serial"|id="serial"/);
	assert.match(html, /aria-controls="firmware"/);
	assert.match(html, /id="logSource"/);
	assert.match(html, /prelude-telemetry-v1/);
	assert.doesNotMatch(html, /innerHTML|https?:/);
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

test('多图页仪器引线可以移动，原接线、仪器端点和网络必须可核对', async () => {
	const { matchesMeterLeads } = await import('../../src/instrument-wires.ts');
	const wire = { net: 'SCL', line: [0, 0, 0, 50, 0, 50, 60, 50] };
	const plus = { ...wire, line: [...wire.line, 0, 0, 0, -10, 20, -10, 0, -10] };
	const tips = ['20,-10'];
	assert.ok(matchesMeterLeads(wire, plus, tips));
	assert.ok(!matchesMeterLeads(wire, plus, ['20,10']));
	assert.ok(!matchesMeterLeads(wire, { ...plus, net: 'SDA' }, tips));
	assert.ok(!matchesMeterLeads(wire, { ...plus, line: plus.line.slice(4) }, tips));
	assert.ok(!matchesMeterLeads(wire, { ...plus, line: [...plus.line, 0, 0, 45, 0] }, tips));
});
test('成包只注册普通原理图和自身控制条，拒绝旧转换、引擎和跨页路径', async () => {
	const h = host(fixture());
	const api = h.api();
	assert.deepEqual(Object.keys(config.headerMenus), ['sch']);
	assert.equal(api.convertSheet, undefined);
	assert.equal(api.stageSheet, undefined);
	assert.doesNotMatch(bundle, /sch_SimulationEngine|addSimulationEnginePullEventListener|CosimPageV2|prelude-engine-events/);
	const clock = await zip.file('iframe/clock.html').async('string');
	for (const action of ['startPrelude','pausePrelude','resumePrelude','stopPrelude','toggleCurrent','step'])
		assert.ok(clock.includes(action), action);
});

test('多页原理图拒绝读入局部网表', async t => {
	const prev = globalThis.eda;
	t.after(() => { globalThis.eda = prev; });
	globalThis.eda = { dmt_Schematic: { getAllSchematicPagesInfo: () => ['one','two'].map(uuid => ({ uuid, parentSchematicUuid: 's' })) } };
	const { readRawPage } = await import('../../src/sheet.ts');
	await assert.rejects(readRawPage('one'), /单页/);
});

test('控制条实际按钮跟随原理图遥测，暂停后能单步，销毁时退订', async () => {
	const html = await zip.file('iframe/clock.html').async('string');
	const controls = Object.fromEntries([...html.matchAll(/id="(\w+)"/g)].map(([,id]) => [id, {
		disabled: true, setAttribute(k, v) { this[k] = v; },
	}]));
	let feed, close, cancelled = false;
	const sent = [];
	const sys_MessageBus = {
		subscribe(name, fn) {
			assert.equal(name, 'prelude-telemetry-v1');
			feed = fn;
			return { cancel() { cancelled = true; } };
		},
		publish(name, data) { assert.equal(name, 'prelude-control-v1'); sent.push(data); },
	};
	compileFunction(html.split('<script>')[1].split('</script>')[0],
		['eda','document','window','setInterval','clearInterval'])({ sys_MessageBus },
		{ getElementById: id => controls[id] },
		{ addEventListener: (_, fn) => { close = fn; } }, () => 1, () => {});
	assert.equal(sent.shift(), 'snapshot');
	for (const [runState, button, action] of [
		['idle','play','startPrelude'], ['running','play','pausePrelude'],
		['paused','step','step'], ['paused','play','resumePrelude'],
		['running','flow','toggleCurrent'], ['paused','voltage','toggleVoltageLabels'], ['running','current','toggleCurrentLabels'], ['running','end','stopPrelude'],
	]) {
		const page = { project: 'p', frame: 'a', runId: runState === 'idle' ? null : 'run' };
		feed({ ...page, runState, us: 1250, hostActive: runState !== 'idle', currentAnimation: true });
		assert.equal(controls.time.textContent, '1.250 ms');
		assert.equal(controls.step.disabled, runState !== 'paused');
		assert.equal(controls[button].disabled, false);
		controls[button].onclick();
		assert.equal(controls[button].disabled, true);
		assert.deepEqual(sent.shift(), { ...page, action, type: 'bar' });
	}
	close();
	assert.ok(cancelled);
});
