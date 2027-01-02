import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import JSZip from 'jszip';
import { examplePage } from './example-page.mjs';
import { labNetwork } from '../../src/lab-network.ts';
import { labC3, labSht, labParts } from '../../src/lab-parts.ts';

const profile = process.env.PRELUDE_PROFILE ?? 'marketplace';
const compatibility = profile === 'compat';
const netlist = '<circuit><item itemtype="Led" CircId="Led-20"/></circuit>';
const wrap = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [`getState_${key}`, () => value]));

// A saved direct drawing. The controller has to rebuild the circuit from
// ordinary library parts, pin coordinates and wires on every new launch.
function drawing(dual) {
	const parts = [];
	const wires = [];
	function device(id, spec, X, Y) {
		const pins = spec.pins.map(p => ({ PinNumber: p.number, PinName: p.name, X: X + p.x, Y: Y + p.y }));
		parts.push({
			PrimitiveId: id,
			ComponentType: 'part',
			Designator: id,
			X,
			Y,
			Rotation: 0,
			Mirror: false,
			pins,
			Component: { uuid: spec.deviceId },
			Symbol: { uuid: spec.symbolId },
			OtherProperty: spec.attributes('system'),
		});
	}
	function passive(title, model, pads, props = {}) {
		const pins = pads.map(([X, Y], i) => ({ PinNumber: String(i + 1), X, Y }));
		const id = title + parts.length;
		parts.push({
			PrimitiveId: id,
			ComponentType: 'part',
			Designator: id,
			X: pins[0].X,
			Y: pins[0].Y,
			Rotation: 0,
			Mirror: false,
			pins,
			Component: { uuid: model },
			Symbol: { uuid: model },
			OtherProperty: { 'Sim Model Title': title, 'Sim Model': model, 'SimulIDE Params': '{}', ...props },
		});
	}
	function wire(...Line) {
		wires.push(wrap({ PrimitiveId: `w${wires.length}`, Line, Net: '' }));
	}
	function power(high, x, y, a, b) {
		if (high)
			passive('Rail', 'e361280e076044b7ac25ead4da468c6c', [[x, y]], { 'Voltage[V]': '3.3V' });
		else passive('Ground', 'd7342c605c3e490394b955d1289b7e9e', [[x, y]]);
		wire([x, y, a, b]);
	}
	for (const [id, x] of dual ? [['U1', 390], ['U2', 1200]] : [['U1', 390]]) {
		device(id, labC3, x, 430);
		for (const y of [510, 490, 350, 330]) power(y > 400, x - 120, y, x - 75, y);
	}
	device('TH1', labSht, 800, 455);
	power(true, 935, 490, 870, 490);
	power(false, 685, 430, 730, 430);
	power(false, 935, 430, 870, 430);
	for (const [x, y] of [[550, 490], [640, 450]]) {
		passive('Resistor', '8be60972bfca48309599b114ee1ccaf4', [[x, 540], [x, 580]], { Value: '10000Ω' });
		power(true, x, 635, x, 580);
		wire([465, y, x, y], [x, y, 730, y], [x, 540, x, y]);
	}
	passive('Resistor', '8be60972bfca48309599b114ee1ccaf4', [[570, 350], [610, 350]], { Value: '330Ω' });
	passive('LED', '44bd69847a634b36a1289e6297577e87', [[695, 350], [735, 350]]);
	wire([465, 350, 570, 350]);
	wire([610, 350, 695, 350]);
	power(false, 800, 350, 735, 350);
	return { parts, wires };
}

function localDisk() {
	const files = new Map();
	const directories = new Set(['/eda']);
	return {
		getEdaPath: () => '/eda',
		existsPathInFileSystem: uri => files.has(uri) || directories.has(uri),
		createDirectoryInFileSystem: uri => !!directories.add(uri),
		saveFileToFileSystem: (uri, blob) => {
			assert.ok(blob instanceof Blob);
			files.set(uri, new File([blob], uri.split('/').at(-1)));
			return true;
		},
		readFileFromFileSystem: uri => files.get(uri),
		deleteFileInFileSystem: uri => files.delete(uri),
	};
}

async function integratedHost() {
	const { version, uuid } = JSON.parse(readFileSync('extension.json'));
	const zip = await JSZip.loadAsync(readFileSync(process.env.COSIM_EEXT ?? `build/dist/${profile}/Prelude-v${version}.eext`));
	const config = JSON.parse(await zip.file('extension.json').async('string'));
	assert.equal(config.uuid, uuid);
	assert.equal(config.version, version);
	assert.equal(JSON.parse(await zip.file('dist/resources.json').async('string')).profile, profile);
	const asset = path => zip.file(path).async('uint8array');
	const bundle = await zip.file('dist/index.js').async('string');
	const load = compileFunction(`${bundle}\nreturn edaEsbuildExportName;`, ['eda', 'setTimeout', 'clearTimeout', 'URL']);

	// Each launch re-evaluates the extension. Only the supplied disk and,
	// when explicitly requested, the serialized user configuration survive.
	function launch(disk, { project = 'project', frame = 'lab', dual = false, rename = {}, parts: imported, wires: lines, storage, flags = [] } = {}) {
		const { parts, wires } = imported ? { parts: imported, wires: lines } : drawing(dual);
		for (const part of parts) part.UniqueId ??= 'lab-' + part.PrimitiveId;
		for (const part of parts)
			part.Designator = rename[part.PrimitiveId] ?? part.Designator;
		const sheet = wrap({ PrimitiveId: frame, ComponentType: 'sheet', OtherProperty: {} });
		const listeners = new Map();
		const topics = new Map();
		const messages = [];
		const frames = [];
		const windows = new Map();
		const reports = [];
		const guides = [];
		let selected = [];
		const h = { markers: [], messages, frames, windows, reports, guides, project, frame };
		const bus = {
			subscribe(key, fn) {
				topics.set(key, fn);
				return { cancel: () => topics.delete(key) };
			},
			publish: (key, payload) => topics.get(key)?.(payload),
		};
		const register = (id, _, fn) => listeners.set(id, fn);
		const sdk = {
			dmt_Project: { getCurrentProjectInfo: () => ({ uuid: h.project }) },
			dmt_Event: { addEditorTabEventListener: (_, event, fn) => { h.close = (tabId = `${h.frame}@${h.project}`) => fn(event, { tabId }); } },
			lib_LibrariesList: { getSystemLibraryUuid: () => 'system', registerExtendLibrary: () => 'addon' },
			sch_Event: {
				isEventListenerAlreadyExist: id => listeners.has(id),
				addMouseEventListener: register,
				addPrimitiveEventListener: register,
				addSimulationEnginePullEventListener: () => assert.fail('普通原理图不能注册宿主仿真引擎'),
				removeEventListener: id => listeners.delete(id),
			},
			sch_SimulationEngine: { pushData: (...args) => { frames.push(args); assert.fail('禁止写入宿主引擎'); } },
			sch_PrimitiveComponent: {
				get: (id) => {
					const part = parts.find(p => p.PrimitiveId === id);
					return part && wrap(part);
				},
				getAll: kind => [...(kind ? [] : [sheet, ...flags.map(wrap)]), ...parts.map(wrap)],
				getAllPrimitiveId: () => [h.frame],
				getAllPinsByPrimitiveId: id => parts.find(p => p.PrimitiveId === id).pins.map(wrap),
			},
			sch_PrimitiveWire: { getAll: () => wires },
			sch_SelectControl: { clearSelected: () => { selected = []; }, doSelectPrimitives: ids => { selected = ids; return true; }, getAllSelectedPrimitives_PrimitiveId: () => selected },
			sys_MessageBus: bus,
			sys_HeaderMenu: { replaceHeaderMenus(menus) {
				assert.deepEqual(menus.sch, config.headerMenus.sch);
				const group = menus.simulationSchematicSimulIDE[0];
				assert.deepEqual(group.menuItems.slice(1), config.headerMenus.simulationSchematicSimulIDE[0].menuItems.slice(1));
				h.header = group.title;
				h.actions = group.menuItems[0].menuItems.map(item => item.registerFn);
			} },
			sys_Window: { getViewportSize: () => ({ width: 1366, height: 768 }) },
			sys_IFrame: {
				isIFrameAlreadyExist: id => windows.has(id),
				showIFrame: id => windows.has(id),
				openIFrame: (path, width, height, id, props) => {
					assert.ok(zip.file(path.slice(1)), path);
					windows.set(id, { path, width, height, ...props });
					return true;
				},
				modifyIFrame: (id, changes) => {
					Object.assign(windows.get(id), changes);
					return true;
				},
				closeIFrame: id => windows.delete(id),
			},
			sys_FileSystem: {
				...disk,
				getExtensionFile: async name => new Blob([await asset(name)]),
				openReadFileDialog: () => h.local,
				saveFile: async (blob, name) => reports.push({ name, content: await blob.text() }),
			},
			sys_Storage: storage ?? { getExtensionUserConfig: () => undefined, setExtensionUserConfig: () => true },
			sys_Dialog: { showInformationMessage: text => messages.push(text) },
			sys_Message: { showToastMessage: text => messages.push(text) },
		};
		{
			const tabId = frame + '@' + project;
			h.switchTab = async (next, projectId = h.project) => {
				h.frame = next;
				h.project = projectId;
				await h.tick?.();
			};
			sdk.dmt_SelectControl = { getCurrentDocumentInfo: () => ({ documentType: 1, uuid: h.frame, tabId: `${h.frame}@${h.project}`, parentProjectUuid: h.project }) };
			sdk.dmt_Schematic = { getAllSchematicPagesInfo: () => [{ uuid: h.frame, parentSchematicUuid: 'schematic' }] };
			sdk.dmt_EditorControl = {
				getSplitScreenTree: () => ({ tabs: [{ tabId, documentType: 1 }] }),
				generateIndicatorMarkers: (marks, color, width, zoom, tab) => {
					assert.equal(tab, tabId);
					assert.equal(zoom, false);
					h.markers.push({ marks, color, width });
					return true;
				},
				removeIndicatorMarkers: tab => { assert.equal(tab, tabId); h.markers.push({ clear: true }); return true; },
			};
			sdk.sch_ManufactureData = { getNetlistFile: () => {
				const graph = labNetwork(wires.map(w => ({ line: w.getState_Line(), label: w.getState_Net() })),
					flags.map(({ X, Y, Net }) => ({ x: X, y: Y, name: Net })));
				// Ordinary schematic netlists carry the power flags' actual net names.
				for (const flag of flags) if (['3V3','5V','GND'].includes(flag.Net))
					graph.power(flag.X, flag.Y, flag.Net, flag.PrimitiveId);
				const components = Object.fromEntries(parts.map(p => [p.UniqueId || 'net-' + p.PrimitiveId, {
					props: { ...p.OtherProperty, Designator: p.Designator },
					pinInfoMap: Object.fromEntries(p.pins.map(pin => [pin.PinNumber, {
						number: pin.PinNumber, name: pin.PinName ?? '', net: pin.Net ?? graph.net(pin.X, pin.Y),
					}])),
				}]));
				return new Blob([JSON.stringify({ components })]);
			} };
		}
		for (const kind of ['Attribute', 'Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Text'])
			sdk[`sch_Primitive${kind}`] = { getAll: () => [] };
		bus.subscribe('prelude-telemetry-v1', (data) => {
			h.readings = data;
		});
		bus.subscribe('prelude-pin-guide-state-v1', data => guides.push(data));
		h.pick = (id) => {
			selected = [id];
			const listener = listeners.get('prelude-page-v1-mouse') ?? listeners.get('prelude-lab-selection');
			assert.ok(listener, '缺少图页选中事件');
			return listener('selected');
		};
		h.doubleClick = async (id) => {
			await h.pick(id);
			await h.pick(id);
		};
		h.edit = () => listeners.get('prelude-page-v1')?.();
		h.control = cmd => bus.publish('prelude-control-v1', cmd);
		h.analysisPanel = async (op, runId, body = {}) => {
			let reply;
			const tool = body.tool ?? 'sweep';
			const task = bus.subscribe('prelude-analysis-v1-' + tool, data => { reply = data; });
			try { await h.control({ type:'analysis', tool, id:1, op, project:h.project, frame:h.frame, runId, ...body }); }
			finally { task.cancel(); }
			assert.ok(reply, '面板没有收到回执');
			return reply;
		};
		let reqSeq = 0;
		h.request = async (method, params = {}, origin = 'mcp') => {
			let reply;
			const id = `test-${++reqSeq}`;
			const task = bus.subscribe('prelude-reply-v2', (data) => {
				reply = data;
			});
			await bus.publish('prelude-request-v2', { protocolVersion: 2, id, actionId: id, origin, method, params: { frame: h.frame, ...params } });
			task.cancel();
			assert.ok(reply?.ok, reply?.error || messages.join('\n'));
			return reply.data;
		};
		h.readStorage = async cmd => {
			let value;
			const task = bus.subscribe('prelude-telemetry-v1-storage-' + cmd.slot, reply => { value = reply; });
			try { await h.control({ type: 'storagePage', ...cmd }); return value; }
			finally { task.cancel(); }
		};
		h.files = async () => Object.fromEntries((await h.request('status')).controllers.map(c => [c.ref, c.file]));
		h.start = async () => {
			await api().startPrelude();
			await h.control('snapshot');
			assert.equal(h.readings?.phase, 'running', messages.join('\n'));
		};
		h.end = () => api().stopPrelude();
		h.pause = () => api().pausePrelude();
		h.resume = () => api().resumePrelude();
		h.write = async (ref, action) => {
			const uid = 'lab-' + parts.find(p => p.Designator === ref).PrimitiveId;
			await h.request('open', { ref });
			await h.control('snapshot');
			const slot = h.readings.panels.indexOf(uid);
			assert.ok(slot >= 0, `未打开 ${ref} 主控面板`);
			await h.control({ type: 'firmware', uid, slot, action });
		};
		h.patch = async (bytes) => {
			const topic = 'prelude-build-update';
			let receipt;
			const task = bus.subscribe(topic, ({ index, offset, length, done, ok }) => {
				if (done)
					receipt = ok;
				else bus.publish(`${topic}-reply`, { index, offset, bytes: Array.from(bytes.subarray(offset, offset + length)) });
			});
			await h.write('U1', { build: 'update', flash: true, files: [{ name: 'app.bin', offset: 0x10000, size: bytes.length }] });
			task.cancel();
			return receipt;
		};
		const api = () => load(sdk, (fn, delay) => {
			// Only virtualize the periodic editor ticker. One-shot UI waits
			// and acknowledgement timeouts need independent cancellation.
			if (delay !== 20 && delay !== 90 && delay !== 600) return setTimeout(fn, delay);
			h.tick = fn;
			return 1;
		}, (id) => {
			if (id === 1) h.tick = undefined;
			else clearTimeout(id);
		}, URL);
		api().activate('onStartupFinished');
		h.actions = config.headerMenus.sch[0].menuItems.flatMap(m => m.menuItems ?? [m]).map(m => m.registerFn);
		h.stop = () => api().stop();
		h.menu = action => { assert.ok(h.actions.includes(action)); return api()[action](); };
		h.import = async (name, bytes) => {
			h.local = new File([bytes], name);
			await h.write('U1', 'local');
			h.local = undefined;
		};
		return h;
	}
	return { launch, old: await asset('dist/sensor.bin'), thermal: await asset('dist/thermal.bin') };
}

test('原理图检查不启动会话，按当前图重读固件和错误，不跨项目借用', async () => {
	const { launch, old } = await integratedHost();
	const page = launch(localDisk(), {dual: true});
	try {
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /U1、U2 尚未绑定匹配的固件/);
		assert.equal(page.windows.size, 0);
		assert.equal(page.markers.length, 0);
		await page.import('app.bin', old);
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /U2 尚未绑定匹配的固件/);
		assert.doesNotMatch(page.messages.at(-1), /U1、/);
		await page.write('U2', 'thermalDemo');
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /已绑定固件.*U1、U2/);
		assert.equal((await page.request('status')).state, 'idle');
		await page.switchTab('lab', 'another');
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /U1、U2 尚未绑定/);
	}
	finally { await page.close(); }
	const empty = launch(localDisk(), {parts: [], wires: []});
	try {
		await empty.menu('checkSchematic');
		assert.match(empty.messages.at(-1), /未找到可联算|空白|没有器件/);
		assert.equal(empty.windows.size, 0);
		assert.equal(empty.markers.length, 0);
	}
	finally { await empty.close(); }
});

test('从空白页按库符号实际脚位搭开关、330 Ω、LED 和电源标记，检查后点亮再断开', async () => {
	const { launch } = await integratedHost();
	const parts = [['SW1','bzcn.tsa016',165,80], ['R1','generic.resistor',330,100], ['LED1','xinglight.green',490,100]]
		.map(([ref, model, X, Y]) => {
			const spec = labParts.find(p => p.model === model);
			const pins = spec.pins.map(p => ({ PinNumber:p.number, PinName:p.name, X:X + p.x, Y:Y + p.y }));
			return { PrimitiveId:ref, ComponentType:'part', Designator:ref, OtherProperty:spec.attributes(),
				Component:{uuid:spec.deviceId}, Symbol:{uuid:spec.symbolId}, Mirror:false, X, Y, Rotation:0, pins };
		});
	const flags = ['3V3', 'GND'].map((Net,i) => ({ PrimitiveId:'flag'+i, ComponentType:'netflag', Net, X:i ? 600 : 40, Y:100 }));
	const wires = [[40,100,100,100],[230,100,290,100],[370,100,450,100],[530,100,600,100]]
		.map((Line,i) => wrap({ PrimitiveId:'wire'+i, Line:[Line], Net:'' }));
	const page = launch(localDisk(),{parts,wires,flags});
	try {
		await page.menu('checkSchematic');
		const message = page.messages.at(-1);
		assert.match(message, /无需固件/);
		assert.match(message, /3V3 3.3 V/);
		assert.doesNotMatch(message, /开路|未连接/);
		assert.equal(page.windows.size, 0);
		const { runId } = await page.request('start',{paused:true});
		const at = () => page.request('advance',{us:100,runId});
		assert.equal((await at()).leds[0].lit,false);
		await page.pick('SW1');
		const on = await at();
		assert.ok(on.leds[0].lit && on.leds[0].ma > 0);
		assert.ok(Math.abs(on.loads.find(r=>r.ref==='R1').ma-on.leds[0].ma)<0.001);
		await page.menu('checkSchematic');
		assert.equal((await page.request('status')).runId,runId);
		await page.pick('SW1');
		assert.equal((await at()).leds[0].lit,false);
		await page.request('stop',{runId});
		parts[1].OtherProperty.Value='bad Ω';
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /R1.*阻值/);
		parts[1].OtherProperty.Value = '330Ω';
		wires.splice(1,1);
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /SW1 的 3、4 脚均未连接/);
		assert.match(page.messages.at(-1), /R1.1 未连接/);
	}
	finally { await page.close(); }
});

test('本机固件 · 独立页重启、按地址写入、隔离及失败恢复', async (t) => {
	const { launch, old, thermal } = await integratedHost();
	await t.test('MCP 绑定三份 C3 工程固件，主控可卸载，重开保留绑定且不推送示例控件', async () => {
		const disk = localDisk();
		let page = launch(disk);
		for (const [example, title] of [
			['thermal', '温控灯示例'],
			['pwm', 'PWM 与仪器'],
			['displays', 'LCD 与 OLED'],
		]) {
			const result = await page.request('firmware', { ref: 'U1', example });
			assert.equal(result.example, example);
			assert.equal(result.name, title);
			assert.deepEqual(await page.files(), { U1: title }, page.messages.join(' / '));
			await page.close();
			page = launch(disk);
			assert.deepEqual(await page.files(), { U1: title });
			await page.request('open', { ref: 'U1' });
			await page.control('snapshot');
			assert.equal(page.readings.file, title);
			assert.match(page.readings.firmwareSummary, /已恢复本机 Flash/);
			for (const key of ['courseExamples', 'debugPoints', 'examples', 'activeExampleHint', 'legacyExamples',
				'thermalActive', 'thermalDemo', 'thermalPins', 'serialHint'])
				assert.equal(Object.hasOwn(page.readings, key), false, key);
			await page.write('U1', 'unload');
			assert.deepEqual(await page.files(), { U1: null });
		}
		await page.close();
	});
	await t.test('反复启停、暂停及继续保留 Flash 绑定，不累积主控窗口', async () => {
		const page = launch(localDisk());
		await page.write('U1', 'thermalDemo');
		const cycles = Number(process.env.PRELUDE_CYCLES || 12);
		assert.ok(Number.isInteger(cycles) && cycles >= 12 && cycles <= 1000);
		const samples = [];
		for (let i = 0; i < cycles; i++) {
			await page.start();
			await page.tick();
			await page.pause();
			await page.control('snapshot');
			assert.equal(page.readings.phase, 'paused');
			await page.resume();
			await page.tick();
			await page.end();
			await page.control('snapshot');
			assert.equal(page.readings.phase, 'armed');
			assert.deepEqual(await page.files(), { U1: '温控灯示例' });
			assert.equal(page.windows.size, 1);
			if ((i + 1) % 4 === 0 && global.gc) {
				global.gc();
				const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
				samples.push({ cycle: i + 1, rss, heapUsed, arrayBuffers });
			}
		}
		if (samples.length) {
			t.diagnostic('Node 模拟宿主内存（字节）' + JSON.stringify(samples));
			const delta = key => samples.at(-1)[key] - samples[0][key];
			assert.ok(delta('heapUsed') < 32 * 1024 ** 2 && delta('arrayBuffers') < 64 * 1024 ** 2, '启停后保留内存超过回归预算');
		}
		await page.close();
		assert.equal(page.windows.size, 0);
	});
	await t.test('重开后仅更新 app，再次重启无需打开面板直接运行温控灯', async () => {
		const disk = localDisk();
		const first = launch(disk);
		await first.import('sensor.bin', old);
		assert.deepEqual(await first.files(), { U1: 'sensor.bin' }, first.messages.join('\n'));
		await first.close();
		const second = launch(disk);
		assert.deepEqual(await second.files(), { U1: 'sensor.bin' });
		assert.equal(await second.patch(thermal.subarray(0x10000)), true, second.messages.join('\n'));
		await second.stop();
		const fresh = launch(disk);
		// Starting is the first action after reloading. No status or double-click.
		await fresh.start();
		await fresh.control({ type: 'select', uid: 'lab-TH1' });
		await fresh.control({ type: 'input', uid: 'lab-TH1', name: 'temperature', value: 30 });
		const line = 'THERMO: T=30.00 C GPIO7=1 LED=ON';
		for (let i = 0; i < 120 && !fresh.readings.uart.includes(line); i++) {
			await fresh.tick();
			await fresh.control('snapshot');
		}
		assert.ok(fresh.readings.uart.includes(line), fresh.readings.uart.slice(-500));
		assert.ok(fresh.readings.leds[0].lit);
		assert.equal(fresh.frames.length, 0, '独立包不得写入宿主仿真输出');
		await fresh.end();
		assert.deepEqual(await fresh.files(), { U1: 'app.bin' });
		await fresh.stop();
	});
	await t.test('C3 实际提交 NVS，停机后全新宿主读到上次计数', async (t) => {
		const bin = new URL('../../../lab/esp-flash-core/c3-nvs.bin', import.meta.url);
		if (!existsSync(bin))
			return t.skip('请用 tests/esp/build-flash-snapshot.sh 生成计数固件');
		const disk = localDisk();
		for (const count of [1, 2]) {
			const h = launch(disk);
			if (count === 1)
				await h.import('counter.bin', readFileSync(bin));
			await h.start();
			for (let i = 0; i < 150 && !h.readings.uart.includes('count='); i++) {
				await h.tick();
				await h.control('snapshot');
			}
			assert.equal(h.readings.uart.match(/count=(\d+)/)?.[1], String(count), h.readings.uart.slice(-500));
			await h.end();
			await h.close();
		}
	});
	await t.test('主控独立日志和 GPIO 观察各自绑定，关原面板仍能按主控导出', async () => {
		const h = launch(localDisk(), { dual: true });
		for (const ref of ['U1', 'U2']) {
			await h.request('open', { ref });
			h.local = new File([old], `${ref}.bin`);
			await h.write(ref, 'local');
		}
		const a = { slot: 0, uid: 'lab-U1' };
		const b = { slot: 1, uid: 'lab-U2' };
		const stale = { slot: 0, uid: b.uid };
		assert.deepEqual(h.readings.panels, [a.uid, b.uid]);
		await h.control({ type: 'logWindow', ...stale });
		assert.equal(h.windows.size, 2);
		for (const owner of [a, b]) {
			await h.control({ type: 'logWindow', ...owner });
			const window = h.windows.get(`preludeLog${owner.slot}`);
			assert.equal(window.path, `/dist/log-${owner.slot}.html`);
			assert.ok(window.title.startsWith(owner.uid.slice(4)));
		}
		const first = h.windows.get('preludeLog0');
		const next = h.windows.get('preludeLog1');
		const before = { ...first };
		await h.control({ type: 'logResize', slot: 1, width: 880, height: 460 });
		assert.deepEqual([next.width, next.height], [880, 460]);
		assert.deepEqual(first, before);
		const observe = (owner, pins) => h.control({ type: 'pinWatch', ...owner, pins });
		const panels = () => h.readings.controllers.map(c => c.pinWatch);
		await observe(a, [7, 4]);
		await observe(b, [5]);
		assert.deepEqual(panels(), [[7, 4], [5]]);
		await observe(stale, [6]);
		await observe(a, [7, 999]);
		await observe(b, ['4']);
		assert.deepEqual(panels(), [[7, 4], [5]]);
		await h.write('U1', 'thermalDemo');
		assert.deepEqual(panels(), [[7, 4], [5]]);
		assert.equal(h.readings.controllers[1].file, 'U2.bin');
		assert.notEqual(h.readings.controllers[0].file, 'U1.bin');
		await h.start();
		assert.deepEqual(panels(), [[7, 4], [5]]);
		assert.deepEqual(h.readings.controllers.map(c => c.unconnected.map(p => p.io)), [[4], [5]]);
		await h.tick();
		await h.control('snapshot');
		assert.ok(h.windows.delete('preludeFirmware'));
		assert.ok(h.windows.delete('preludeFirmware1'));
		for (const { slot, uid } of [a, b]) {
			await h.control({ type: 'export', startedAt: h.readings.startedAt, format: 'jsonl', slot });
			const report = h.reports[slot];
			const ref = uid.slice(4);
			assert.ok(report.name.startsWith(`esp-log-${ref}-`));
			assert.deepEqual(JSON.parse(report.content.split('\n')[0]).controller, { uid, ref });
		}
		await h.end();
		assert.equal(h.windows.size, 2);
		await h.close();
		assert.equal(h.windows.size, 0);
	});
	await t.test('同页两颗主控分别恢复，换工程或图框不串用，卸载只清除目标芯片', async () => {
		const disk = localDisk();
		const first = launch(disk, { dual: true });
		assert.deepEqual(await first.files(), { U1: null, U2: null });
		for (const [ref, bytes] of [['U1', old], ['U2', thermal]]) {
			first.local = new File([bytes], `${ref}.bin`);
			await first.write(ref, 'local');
		}
		assert.deepEqual(await first.files(), { U1: 'U1.bin', U2: 'U2.bin' }, first.messages.join('\n'));
		await first.stop();
		for (const changed of [{ project: 'other' }, { frame: 'another' }])
			assert.deepEqual(await launch(disk, { dual: true, ...changed }).files(), { U1: null, U2: null });
		const swapped = launch(disk, { dual: true, rename: { U1: 'U2', U2: 'U1' } });
		assert.deepEqual(await swapped.files(), { U1: 'U2.bin', U2: 'U1.bin' });
		await swapped.stop();
		const second = launch(disk, { dual: true });
		assert.deepEqual(await second.files(), { U1: 'U1.bin', U2: 'U2.bin' });
		await second.write('U1', 'unload');
		await second.stop();
		assert.deepEqual(await launch(disk, { dual: true }).files(), { U1: null, U2: 'U2.bin' });
	});
	await t.test('临时固件随打开的图页保留，跨工程、关闭后台页和卸载互不干扰', async () => {
		const denied = { ...localDisk(), getEdaPath() { throw Error('denied'); } };
		const page = launch(denied);
		await page.import('first.bin', old);
		await page.switchTab('other');
		assert.deepEqual(await page.files(), { U1: null });
		await page.import('second.bin', thermal);
		await page.switchTab('lab');
		assert.deepEqual(await page.files(), { U1: 'first.bin' });
		await page.switchTab('lab', 'another-project');
		assert.deepEqual(await page.files(), { U1: null });
		await page.close('lab@project');
		await page.switchTab('other', 'project');
		assert.deepEqual(await page.files(), { U1: 'second.bin' });
		await page.write('U1', 'unload');
		await page.switchTab('lab');
		assert.deepEqual(await page.files(), { U1: null });
		await page.switchTab('other');
		assert.deepEqual(await page.files(), { U1: null });
		await page.import('third.bin', old);
		await page.close();
		assert.deepEqual(await page.files(), { U1: null });
		await page.import('last.bin', old);
		await page.request('close_page');
		assert.deepEqual(await page.files(), { U1: null });
		await page.close();
	});
	await t.test('禁止外部交互时仍可手动加载两颗主控，重复读写只提示一次', async () => {
		const denied = { ...localDisk(), getEdaPath() { throw Error('denied'); } };
		const session = launch(denied, { dual: true });
		await session.files();
		for (const [ref, bytes] of [['U1', old], ['U2', thermal]]) {
			session.local = new File([bytes], ref + '.bin');
			await session.write(ref, 'local');
		}
		assert.deepEqual(await session.files(), { U1: 'U1.bin', U2: 'U2.bin' });
		const notices = session.messages.filter(line => line.includes('仅本次会话'));
		assert.equal(notices.length, 1, session.messages.join(' / '));
		assert.match(notices[0], /允许外部交互/);
		await session.stop();
	});
	await t.test('覆盖写入失败保留当前及重启后的旧镜像，首次无法保存明确提示仅本次可用', async () => {
		const disk = localDisk();
		const first = launch(disk);
		await first.import('original.bin', old);
		await first.stop();
		const readonly = { ...disk, saveFileToFileSystem: () => false };
		const second = launch(readonly);
		assert.deepEqual(await second.files(), { U1: 'original.bin' });
		assert.equal(await second.patch(thermal.subarray(0x10000)), false);
		assert.deepEqual(await second.files(), { U1: 'original.bin' });
		await second.stop();
		assert.deepEqual(await launch(disk).files(), { U1: 'original.bin' });
		const session = launch(readonly, { project: 'new' });
		await session.import('temporary.bin', thermal);
		assert.deepEqual(await session.files(), { U1: 'temporary.bin' });
		assert.match(session.messages.join('\n'), /本次|会话|临时/);
		await session.stop();
		assert.deepEqual(await launch(disk, { project: 'new' }).files(), { U1: null });
	});
	await t.test('文件落盘后宿主报错或写入不完整，重启仍使用上次成功烧录的镜像', async () => {
		const disk = localDisk();
		const first = launch(disk);
		await first.import('stable.bin', old);
		await first.stop();
		for (const failure of ['rejected', 'interrupted', 'truncated']) {
			let attempted = false;
			const h = launch({
				...disk,
				saveFileToFileSystem: (uri, blob) => {
					attempted = true;
					disk.saveFileToFileSystem(uri, failure === 'rejected' ? blob : blob.slice(0, 64));
					if (failure === 'interrupted')
						throw new Error('写入中断');
					return failure === 'truncated';
				},
			});
			assert.deepEqual(await h.files(), { U1: 'stable.bin' });
			assert.equal(await h.patch(thermal.subarray(0x10000)), false, failure);
			assert.ok(attempted, failure);
			assert.deepEqual(await h.files(), { U1: 'stable.bin' }, failure);
			await h.stop();
			assert.deepEqual(await launch(disk).files(), { U1: 'stable.bin' }, failure);
		}
	});
});

test('同一工程四张普通原理图各用 U1，重开后不串固件且可直接运行', async () => {
	const { launch } = await integratedHost();
	const disk = { ...localDisk(), getEdaPath() { throw Error('denied'); } };
	const settings = new Map();
	const storage = {
		getExtensionUserConfig: key => structuredClone(settings.get(key)),
		setExtensionUserConfig: async (key, value) => !!settings.set(key, structuredClone(value)),
	};
	const cases = [
		['01-Temperature-LED','thermal','温控灯示例'],
		['02-PWM-Instruments','pwm','PWM 与仪器'],
		['03-LCD-OLED','displays','LCD 与 OLED'],
		['04-Bus-Display','buses','三总线与 OLED'],
	];
	const open = async name => launch(disk, { ...await examplePage(name), project:'shared-examples', storage });
	const frames = new Set();
	for (const [name, example, label] of cases) {
		const page = await open(name);
		try {
			assert.deepEqual(await page.files(), {U1:null});
			assert.ok((await page.request('preflight')).ok);
			frames.add(page.frame);
			assert.equal((await page.request('firmware', {ref:'U1',example})).name,label);
		}
		finally { await page.close(); }
	}
	assert.equal(frames.size, cases.length);
	for (const [name, example, label] of cases.reverse()) {
		const page = await open(name);
		try {
			assert.deepEqual(await page.files(), {U1:label});
			const {runId} = await page.request('start',{paused:true});
			try {
				const data = await page.request('advance',{runId,us:250000},'cli');
				assert.equal(data.runId,runId);
				assert.equal(data.controllers[0].file,label);
				if (example === 'thermal') assert.ok(data.sensor.reads>0 && data.leds.length===1);
				if (example === 'pwm') assert.equal(data.instruments.length,2);
				if (example === 'displays') assert.equal(data.displays.length,2);
				if (example === 'buses') assert.equal(data.storage[0].erases,1);
			}
			finally { await page.request('stop',{runId}); }
			assert.equal((await page.request('status')).state,'idle');
		}
		finally { await page.close(); }
	}
});

test('示例工程库与图页仪器', async (t) => {
	const { launch } = await integratedHost();
	for (const [name, example] of [['02-PWM-Instruments', 'pwm'], ['03-LCD-OLED', 'displays']]) {
		await t.test(name + ' 从工程库引脚与连线启动，重开后通过图页 MCP 验收', async () => {
			const disk = localDisk();
			const page = launch(disk, await examplePage(name));
			const result = await page.request('firmware', { ref: 'U1', example });
			await page.close();
			const restored = launch(disk, await examplePage(name));
			assert.deepEqual(await restored.files(), { U1: result.name });
			try {
				await restored.request('start', { paused: true });
				const capture = ref => restored.request('capture', { ref, ms: 200 });
				await capture('LA1');
				if (example === 'pwm') await capture('SC1');
				let data = await restored.request('advance', { us: 250000 });
				for (const device of data.instruments) {
					assert.ok(device.segment.done && !device.segment.full);
					assert.ok(device.segment.count > 1);
				}
				if (example === 'pwm') {
					assert.equal(data.instruments.length, 2);
					assert.ok(data.sensor.reads > 0);
				}
				else {
					for (let i = 1; i < 10; i++) data = await restored.request('advance', { us: 250000 });
					assert.equal(data.displays.length, 2);
					assert.ok(data.displays.every(display => display.on));
				}
			}
			finally {
				await restored.request('stop');
				await restored.close();
			}
		});
	}
});

test('引脚说明 · 接线中只读，接好后按面板归属打开，断线仍须重新预检', async (t) => {
	const { launch } = await integratedHost();
	await t.test('未放主控也可双击查看实物引脚，单击仍供编辑', async () => {
		const { parts } = drawing(false);
		const page = launch(localDisk(), { parts: parts.filter(p => p.PrimitiveId === 'TH1'), wires: [] });
		await page.pick('TH1');
		assert.equal(page.windows.size, 0);
		await page.pick('TH1');
		assert.deepEqual([...page.windows.keys()], ['preludePinGuide'], page.messages.join('\n'));
		assert.equal(page.guides.at(-1).ref, 'TH1');
		assert.ok(page.guides.at(-1).pins.some(pin => pin.name === 'SDA' && pin.connection.includes('上拉')));
		assert.equal((await page.request('status')).ready, false);
		await page.close();
	});
	await t.test('主控供电缺失、接回、再次断线与修复', async () => {
		const board = drawing(false);
		const supply = board.wires.shift();
		const page = launch(localDisk(), board);
		await page.doubleClick('U1');
		assert.deepEqual([...page.windows.keys()], ['preludePinGuide'], page.messages.join('\n'));
		assert.equal(page.guides.at(-1).ref, 'U1');
		assert.equal((await page.request('preflight')).ok, false);
		board.wires.unshift(supply);
		await page.doubleClick('U1');
		assert.ok(page.windows.has('preludeFirmware'), page.messages.join('\n'));
		assert.equal((await page.request('preflight')).ok, true);
		await page.control('snapshot');
		assert.deepEqual(page.readings.panels, ['lab-U1']);
		board.wires.shift();
		await page.edit();
		await page.doubleClick('TH1');
		assert.equal(page.guides.at(-1).ref, 'TH1');
		assert.equal((await page.request('preflight')).ok, false);
		board.wires.unshift(supply);
		await page.doubleClick('TH1');
		assert.equal((await page.request('preflight')).ok, true);
		await page.control('snapshot');
		assert.deepEqual(page.readings.panels, ['lab-U1', 'lab-TH1']);
		await page.close();
	});
	await t.test('双仪器的资料来自各自实际图符，共用引脚窗口不占采集面板', async () => {
		const board = await examplePage('02-PWM-Instruments');
		const page = launch(localDisk(), board);
		for (const [kind, ref] of [['scope', 'SC1'], ['analyzer', 'LA1']]) {
			const part = board.parts.find(p => p.Designator === ref);
			await page.doubleClick(part.PrimitiveId);
			await page.control('snapshot');
			const uid = '@' + kind + ':' + part.PrimitiveId;
			const slot = page.readings.panels.indexOf(uid);
			assert.ok(slot > 0, page.messages.join('\n'));
			await page.control({ type: 'pinGuide', uid, slot });
			const guide = page.guides.at(-1);
			assert.equal(guide.ref, ref);
			assert.equal(guide.pins.length, part.pins.length);
		}
		assert.equal(page.windows.size, 3);
		await page.close();
	});
	await t.test('仅接电源时提示总线接法，接好后 ⓘ 仅能访问所属槽的器件', async () => {
		const board = drawing(false);
		const [signal] = board.wires.splice(8, 1);
		const page = launch(localDisk(), board);
		await page.doubleClick('TH1');
		assert.deepEqual([...page.windows.keys()], ['preludePinGuide'], page.messages.join('\n'));
		assert.equal(page.guides.at(-1).ref, 'TH1');
		board.wires.push(signal); // Some hosts do not emit a primitive event.
		await page.doubleClick('TH1');
		await page.doubleClick('U1');
		await page.control('snapshot');
		assert.deepEqual(page.readings.panels, ['lab-U1', 'lab-TH1']);
		const count = page.guides.length;
		for (const slot of [undefined, 1, '0', -1, 99])
			await page.control({ type: 'pinGuide', uid: 'lab-U1', slot });
		assert.equal(page.guides.length, count);
		await page.control({ type: 'pinGuide', uid: 'lab-U1', slot: 0 });
		assert.equal(page.guides.at(-1).ref, 'U1');
		await page.control({ type: 'pinGuide', uid: 'lab-TH1', slot: 1 });
		assert.equal(page.guides.at(-1).ref, 'TH1');
		assert.equal(page.guides.length, count + 2);
		await page.control('snapshot');
		assert.deepEqual(page.readings.panels, ['lab-U1', 'lab-TH1']);
		assert.equal(page.windows.size, 3);
		await page.close();
	});
});

test('04 正式工程通过 MCP 绑定 F429 固件，无预设停点也能读 SRAM、单步及复位', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), await examplePage('04-Bus-Display'));
	t.after(() => page.close());
	const { uid } = await page.request('firmware', { ref: 'U1', example: 'buses' });
	await page.request('open', { ref: 'U1' });
	await page.control('snapshot');
	assert.equal(page.readings.debugEnabled, true);
	assert.equal('debugPoints' in page.readings, false);
	assert.equal('courseExamples' in page.readings, false);
	const inspect = async () => (await page.request('page_debug', { uid, op: 'inspect', address: 0x20000000 })).debug;
	let entry;
	for (let run = 0; run < 2; run++) {
		await page.request('start', { paused: true });
		try {
			const reset = await inspect();
			entry ??= reset.pc;
			assert.equal(reset.pc, entry);
			assert.equal(reset.retired, 0);
			assert.equal(reset.memory.bytes.length, 16);
			const { debug } = await page.request('page_debug', { uid, op: 'step' });
			assert.equal(debug.retired, 1);
			assert.equal((await inspect()).pc, debug.pc);
		}
		finally { await page.request('stop'); }
	}
});

test('内置示例选择 · 默认关闭外部文件权限时仍可重开 04', async (t) => {
	const { launch, old } = await integratedHost();
	const disk = { ...localDisk(), getEdaPath() { throw Error('denied'); } };
	const board = await examplePage('04-Bus-Display');
	const chip = board.parts.find(p => p.Designator === 'U1');
	const firmware = { ref: 'U1', example: 'buses' };
	const selection = { U1: '三总线与 OLED' };
	// The SDK reads synchronously and writes asynchronously. Serialize each
	// write so an old VM or a mutated object cannot impersonate persistence.
	const settings = new Map();
	const storage = {
		getExtensionUserConfig(key) {
			return settings.has(key) ? JSON.parse(settings.get(key)) : undefined;
		},
		async setExtensionUserConfig(key, value) {
			settings.set(key, JSON.stringify(value));
			return true;
		},
		async deleteExtensionUserConfig(key) { return settings.delete(key); },
	};
	const open = (changes = {}) => launch(disk, { ...board, storage, ...changes });
	const noFlashWarning = page => assert.doesNotMatch(page.messages.join('\n'), /Flash 暂不可用/);
	const run = async (page) => {
		await page.request('start', { paused: true });
		try {
			const result = await page.request('advance', { us: 250000 });
			assert.ok(result.displays[0].on && result.displays[0].writes > 0);
			assert.deepEqual(result.storage.map(f => f.erases), [1]);
		}
		finally { await page.request('stop'); }
	};
	await t.test('选择、冷启动恢复和卸载，工程、图框、器件实例和目标相互隔离', async () => {
		const first = open();
		const result = await first.request('firmware', firmware);
		assert.deepEqual(await first.files(), selection);
		noFlashWarning(first);
		await first.close();
		const stored = JSON.stringify([...settings]);
		assert.match(stored, /buses/);
		assert.ok(stored.length < result.size, '扩展配置仅记录选择，不存入二进制固件');
		for (const changes of [
			{ project: 'other-project' },
			{ frame: 'other-frame' },
			{ parts: board.parts.map(p => p === chip ? { ...p, PrimitiveId: 'new-chip', UniqueId: 'new-chip-uid' } : p) },
		]) {
			const separate = open(changes);
			assert.deepEqual(await separate.files(), { U1: null });
			await separate.close();
		}
		// Same project, frame and UID, but a different processor. Persist a
		// second selection so overwriting either target's key is observable.
		const c3 = drawing(false);
		c3.parts.find(p => p.Designator === 'U1').PrimitiveId = chip.PrimitiveId;
		const alternate = open(c3);
		assert.deepEqual(await alternate.files(), { U1: null });
		await alternate.write('U1', 'thermalDemo');
		assert.deepEqual(await alternate.files(), { U1: '温控灯示例' });
		await alternate.close();
		const restored = open();
		assert.deepEqual(await restored.files(), selection);
		await restored.request('open', { ref: 'U1' });
		await restored.control('snapshot');
		assert.match(restored.readings.firmwareSummary, /已恢复内置示例/);
		await run(restored);
		noFlashWarning(restored);
		await restored.write('U1', 'unload');
		assert.deepEqual(await restored.files(), { U1: null });
		await restored.close();
		const cleared = open();
		assert.deepEqual(await cleared.files(), { U1: null });
		await cleared.close();
		const other = open(c3);
		assert.deepEqual(await other.files(), { U1: '温控灯示例' });
		await other.close();
	});
	await t.test('自选文件只留本次会话，不进入扩展配置', async () => {
		const custom = { ...drawing(false), project: 'local-only' };
		const page = open(custom);
		await page.import('personal.bin', old);
		assert.deepEqual(await page.files(), { U1: 'personal.bin' });
		await page.close();
		assert.doesNotMatch(JSON.stringify([...settings]), /personal\.bin/);
		const next = open(custom);
		assert.deepEqual(await next.files(), { U1: null });
		await next.close();
	});
	await t.test('扩展配置读写抛错或写入返回失败时，内置 F429 仍可本次运行', async () => {
		for (const unavailable of [
			{ getExtensionUserConfig() { throw Error('denied'); }, async setExtensionUserConfig() { throw Error('denied'); } },
			{ getExtensionUserConfig: () => undefined, setExtensionUserConfig: async () => false },
		]) {
			const page = open({ storage: unavailable });
			await page.write('U1', 'busesDemo');
			assert.deepEqual(await page.files(), selection);
			await run(page);
			await page.close();
			const next = open({ storage: unavailable });
			assert.deepEqual(await next.files(), { U1: null });
			await next.close();
		}
	});
});

test('04 主控开始后按 LX1 面板的单次幅度改变照度，LX2 不随动，暂停期间不计时', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), await examplePage('04-Bus-Display'));
	t.after(() => page.stop());
	await page.request('firmware', { ref: 'U1', example: 'buses' });
	await page.request('open', { ref: 'LX1' });
	await page.start();
	const sensor = ref => page.readings.sensors.find(s => s.ref === ref);
	const { uid } = sensor('LX1');
	const slot = page.readings.panels.indexOf(uid);
	assert.ok(slot >= 0);
	const config = { periodMs: 100, ranges: [{ name: 'illuminance', min: 150, max: 450, maxStep: 50 }] };
	await page.control({ type: 'variation', slot, uid, config });
	for (let i = 0; i < 3000 && (await page.request('status')).hostClock?.us < 420000; i++) await page.tick();
	await page.pause();
	await page.control('snapshot');
	const { events } = sensor('LX1');
	const sequence = events.filter(e => e.mode === 'random').map(e => e.values.illuminance);
	assert.ok(sequence.length >= 5, JSON.stringify(sequence));
	for (let i = 1; i < sequence.length; i++) {
		const step = Math.abs(sequence[i] - sequence[i - 1]);
		assert.ok(step > 0 && step <= 50.00001 && sequence[i] >= 150 && sequence[i] <= 450);
	}
	assert.equal(sensor('LX2').inputs[0].value, 300);
	assert.ok(page.readings.branches.some(b => b.uid === uid && b.path === 'SDA → VSS'));
	await page.tick?.();
	await page.control('snapshot');
	assert.equal(sensor('LX1').inputs[0].value, sequence.at(-1));
	await page.end();
});

test('04 双击 FL1 只读查看当前页、擦除前页编程快照，旧会话和旧面板不能读', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), await examplePage('04-Bus-Display'));
	t.after(() => page.stop());
	await page.request('firmware', { ref: 'U1', example: 'buses' });
	await page.request('open', { ref: 'FL1' });
	await page.start();
	for (let i = 0; i < 3000 && (await page.request('status')).hostClock?.us < 250000; i++) await page.tick();
	await page.pause();
	await page.control('snapshot');
	const { startedAt, storage, panels } = page.readings;
	const uid = storage[0].uid, slot = panels.indexOf(uid);
	assert.ok(slot > 0);
	const cmd = { uid, slot, startedAt, address: 0, lastProgram: false };
	const current = (await page.readStorage(cmd)).page;
	assert.deepEqual(current.bytes, Array(256).fill(255));
	assert.equal(current.lastEraseAddress, 0);
	const saved = (await page.readStorage({ ...cmd, lastProgram: true })).page;
	assert.equal(saved.bytes[0], 0x5A);
	assert.equal(saved.bytes[255], 0xA5);
	assert.equal(saved.address, 0);
	for (const bad of [{ uid: 'other' }, { slot: 0 }, { startedAt: 'old' }, { address: -256 }, { address: 1 }, { address: 0x400000 }])
		assert.equal(await page.readStorage({ ...cmd, ...bad }), undefined);
	assert.equal((await page.readStorage({ ...cmd, address: 0x3FFF00 })).page.bytes.length, 256);
	await page.control('snapshot');
	assert.deepEqual(page.readings.storage, storage);
	await page.end();
	assert.equal(await page.readStorage(cmd), undefined);
});

test('图页命令直接启动，主控暂停后由同一运行编号继续和停止', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk());
	t.after(() => page.close());
	await page.write('U1', 'thermalDemo');
	const { runId, state } = await page.request('start');
	assert.equal(state, 'running');
	await page.tick();
	const result = () => page.request('result', { runId });
	const initial = await result();
	assert.ok(initial.us > 0 && initial.loads.length > 0);
	await page.control({ type: 'transport', slot: 0, uid: 'lab-U1', action: 'pausePrelude' });
	assert.equal((await page.request('status')).hostClock.phase, 'paused');
	await page.tick();
	assert.equal((await result()).us, initial.us);
	await page.request('resume', { runId });
	await page.tick();
	assert.ok((await result()).us > initial.us);
	await page.request('stop', { runId });
	assert.equal((await page.request('status')).hostActive, false);
});

test('普通原理图 02 在同一次运行中处理 PWM、真实分流、双仪器与开关，不触发仿真页', async () => {
	const { launch } = await integratedHost();
	const data = await examplePage('02-PWM-Instruments', 'SCH_PAGE');
	const config = new Map();
	const storage = { getExtensionUserConfig: k => config.get(k), setExtensionUserConfig: (k,v) => !!config.set(k,v) };
	const page = launch(localDisk(), { ...data, storage });
	try {
		const status = () => page.request('status');
		const idle = await status();
		assert.equal(idle.page, 'schematic');
		assert.equal(idle.protocolVersion, 2);
		assert.equal(idle.frame, idle.source);
		assert.equal(idle.capabilities.schematicRun, true);
		assert.equal(idle.capabilities.sheetEdit, true);
		const check = await page.request('preflight');
		assert.equal(check.ok, true, JSON.stringify(check.issues));
		await page.request('firmware', { ref: 'U1', example: 'pwm' });
		const { runId } = await page.request('start', { paused: true });
		assert.ok(runId);
		for (const ref of ['LA1','SC1']) await page.request('capture', { ref, ms: 200, runId });
		const result = await page.request('advance', { us: 250000, runId });
		assert.equal(result.instruments.length, 2);
		for (const device of result.instruments) assert.ok(device.segment.done && device.segment.count > 1);
		const lamp = result.leds[0];
		assert.ok(lamp.meanMA > 0 && lamp.meanMA < 3.6, JSON.stringify(lamp));
		const lastPaint = () => page.markers.slice(page.markers.findLastIndex(m => m.clear) + 1);
		const lampColor = () => lastPaint().find(m => m.marks.some(mark => mark.type === 'circle'))?.color;
		const pwmColor = lampColor();
		assert.ok(pwmColor?.g > 0);
		const marks = lastPaint().filter(m => m.width === 2.2).flatMap(m => m.marks);
		assert.ok(marks.some(m => m.startY === 375 && m.startX >= 415 && m.endX <= 450), JSON.stringify(marks));
		assert.ok(marks.some(m => m.startX === 450 && m.startY >= 340 && m.startY <= 375));
		assert.ok(marks.some(m => m.startY === 340 && m.startX >= 550 && m.startX <= 590));
		assert.ok(!marks.some(m => m.startY === 375 && m.startX > 450 && m.endX > 450), '高阻示波器支线不应闪动');
		await page.menu('toggleCurrent');
		assert.equal(page.readings.currentAnimation, false);
		assert.equal(config.get('prelude.currentAnimation.v1'), false);
		await page.menu('toggleVoltageLabels');
		await page.control({ type:'bar', action:'toggleCurrentLabels', project: page.project, frame: page.frame, runId });
		assert.deepEqual({...page.readings.wireLabels}, {voltage:true,current:true});
		assert.equal(page.readings.us, result.us);
		assert.equal(config.get('prelude.wireLabels.v1'),3);
		await page.control({ type:'bar', action:'toggleVoltageLabels', project: page.project, frame:'stale', runId });
		assert.equal(config.get('prelude.wireLabels.v1'),3);
		await page.menu('toggleCurrentLabels');
		await page.menu('toggleVoltageLabels');
		assert.equal(config.get('prelude.wireLabels.v1'),0);
		assert.equal(page.readings.runId,runId);
		assert.ok(!lastPaint().some(m => m.width === 2.2 && m.marks.some(mark => mark.startY === 375)));
		assert.deepEqual(lampColor(), pwmColor);
		await page.control({ type:'bar', action:'toggleCurrent', project: page.project, frame: page.frame, runId });
		assert.equal(page.readings.currentAnimation, true);
		assert.equal(page.readings.runId, runId);
		assert.equal(page.readings.us, result.us);
		assert.ok(lastPaint().some(m => m.width === 2.2 && m.marks.some(mark => mark.startY === 375)));
		const toggle = (ref, value) => page.request('input', { ref, name: 'closed', value, runId });
		const after = async () => (await page.request('advance', { us: 80000, runId })).leds[0];
		await page.pick(data.parts.find(p => p.Designator === 'SW1').PrimitiveId);
		const on = await after();
		assert.ok(on.meanMA > lamp.meanMA && on.lit, JSON.stringify({ lamp,on }));
		assert.ok(lampColor().g >= pwmColor.g);
		await toggle('SW2', 1);
		const off = await after();
		assert.equal(off.visualBrightness, 0);
		assert.equal(lampColor(), undefined);
		await toggle('SW1', 0);
		await toggle('SW2', 0);
		await page.resume();
		assert.equal((await status()).state, 'running');
		await page.pause();
		assert.equal((await status()).state, 'paused');
		assert.equal((await status()).runId, runId);
		assert.ok((await after()).visualBrightness > 0);
		page.project = 'different-project';
		await assert.rejects(page.request('stop', { runId }), /切换|不匹配/);
		page.project = data.project;
		assert.equal((await status()).runId, runId);
		await page.request('stop', { runId });
		assert.equal(page.markers.at(-1).clear, true);
		assert.deepEqual(page.frames, []);
		data.wires.splice(data.wires.findIndex(w => w.getState_Line().flat().join(',') === '495,340,510,340'), 1);
		await page.request('start', { paused: true });
		assert.equal((await page.request('advance', { us: 60000 })).leds[0].visualBrightness, 0);
		await page.request('stop');
	}
	finally { await page.close(); }
});

function analogDrawing() {
	const parts = [];
	function add(ref, model, nets, value) {
		const spec = labParts.find(p => p.model === model);
		const props = spec ? spec.attributes('system') : model === 'SW'
			? { 'Sim Model': '297204aca42f4c8b975c2bc006e9ca18', 'Sim Model Title': 'SPST' }
			: model === 'R'
			? { 'Sim Model': '8be60972bfca48309599b114ee1ccaf4', 'Sim Model Title': 'Resistor' }
			: { 'Sim Model': '44bd69847a634b36a1289e6297577e87', 'Sim Model Title': 'LED' };
		const X = 100 * (1 + parts.length);
		parts.push({
			PrimitiveId: ref, ComponentType: 'part', Designator: ref, OtherProperty: { ...props, Value: value ?? props.Value ?? ref },
			Component: { uuid: spec?.deviceId ?? ref }, Symbol: { uuid: spec?.symbolId ?? ref }, Mirror: false,
			X, Y: 100, Rotation: 0, pins: nets.map((Net,i) => ({
				Net, PinNumber: spec?.pins[i]?.number ?? String(i + 1), PinName: spec?.pins[i]?.name ?? String(i + 1), X, Y: i * 10,
			})),
		});
	}
	return { parts, add };
}

function timerDrawing() {
	const { parts, add } = analogDrawing();
	add('U1', 'ti.ne555', ['GND','timing','out','5V','ctrl','timing','dis','5V']);
	add('R1','R',['5V','dis'],'10k');
	add('R2','R',['dis','timing'],'10k');
	add('C1','generic.capacitor',['timing','GND'],'100nF');
	add('R3','R',['out','lamp'],'330');
	add('LED1','LED',['lamp','GND']);
	return { parts, wires: [] };
}

test('检查器列出按开路处理的器件，不能把没有回路的图报为可直接运行', async () => {
	const { launch } = await integratedHost();
	const { parts, add } = analogDrawing();
	add('R1','R',['3V3','GND'],'330');
	add('X1','unknown',['3V3','GND']);
	parts[1].OtherProperty = { 'Manufacturer Part':'NO_MODEL', Value:'NO_MODEL' };
	const page = launch(localDisk(),{parts,wires:[]});
	try {
		await page.menu('checkSchematic');
		assert.match(page.messages.at(-1), /按开路处理.*X1/);
		assert.equal(page.windows.size,0);
	}
	finally { await page.close(); }
});

test('普通原理图纯电路 NE555 定时与 LED 无需主控和固件，暂停及停止共用运行', async () => {
	const { launch } = await integratedHost();
	const h = launch(localDisk(), timerDrawing());
	try {
		const check = await h.request('preflight');
		assert.equal(check.ok, true, JSON.stringify(check.issues));
		assert.deepEqual((await h.request('status')).controllers, []);
		const start = await h.request('start', { paused: true });
		assert.ok(start.leds[0].lit);
		const low = await h.request('advance', { us: 2300, runId: start.runId });
		assert.ok(!low.leds[0].lit);
		const high = await h.request('advance', { us: 800, runId: start.runId });
		assert.ok(high.leds[0].lit);
		assert.equal(high.runId, start.runId);
		await h.request('stop');
		assert.equal((await h.request('status')).state, 'idle');
	}
	finally { await h.close(); }
});

test('成包原理图分析 · 从面板零时刻启动、通过 MCP 扫描、CLI 读取，停机后面板仍可取回', async () => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), timerDrawing());
	try {
		await page.menu('analysisSweep');
		await page.menu('analysisTransient');
		assert.equal(page.windows.get('preludeAnalysis-sweep')?.path, '/dist/analysis-sweep.html');
		assert.equal(page.windows.get('preludeAnalysis-transient')?.path, '/dist/analysis-transient.html');
		assert.equal((await page.analysisPanel('poll', null, {tool:'transient'})).tab, 'transient');
		const initial = await page.analysisPanel('poll', null);
		assert.equal(initial.state, 'idle');
		const started = await page.analysisPanel('startPaused', null);
		assert.equal(started.state, 'paused', started.error);
		const { runId } = started;
		assert.ok(runId);
		const read = (op, args={}) => page.analysisPanel(op, runId, args);
		const configured = await read('configure', { modules:['transient','pwm'], net:'out', ref:'R3', intervalUs:10 });
		assert.equal(configured.report.us, 0);
		assert.equal((await read('poll',{stamp:configured.stamp})).unchanged, true);
		const {rows} = await page.request('analysis',{runId,analysis:{op:'sweep',ref:'R3',name:'ohms',values:[330,680],dwellUs:10000}});
		assert.equal(rows.length, 2);
		const result = await page.request('analysis',{runId,analysis:{op:'report'}},'cli');
		const panel = await read('poll',{stamp:configured.stamp});
		assert.deepEqual(panel.report.sweep, result.sweep);
		assert.equal(panel.report.us,20000);
		assert.ok(panel.report.pwm.cycles > 0);
		assert.ok(panel.report.pwm.peakMa > 0);
		await page.request('stop',{runId});
		assert.match((await read('advance',{us:10})).error,/运行已变化/);
		const last = await page.analysisPanel('poll',null);
		assert.equal(last.state,'idle');
		assert.equal(last.report.us,20000);
		assert.equal(last.enabled,false);
	}
	finally { await page.close(); }
});

test('成包原理图分析 · NE555 的 MCP、CLI 与菜单共用运行，停用释放采集且不改时钟', async () => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), timerDrawing());
	try {
		const { runId } = await page.request('start', { paused: true });
		assert.ok(runId);
		const analysis = (request, origin = 'mcp', id = runId) =>
			page.request('analysis', { runId: id, analysis: request }, origin);
		const status = await page.request('status');
		assert.equal(status.capabilities.analysis, true);
		const initial = await analysis({ op: 'state' }, 'cli');
		assert.equal(initial.enabled, false);
		assert.ok(initial.nets.includes('out') && initial.nets.includes('timing'));
		assert.ok(initial.parts.some(p => p.ref === 'R3'));
		const config = { op: 'configure', modules: ['static', 'pwm'], net: 'out', ref: 'R3', intervalUs: 10 };
		await assert.rejects(page.request('analysis', { analysis: config }), /runId/);
		await assert.rejects(analysis(config, 'cli', 'stale'), /运行编号/);
		assert.equal((await analysis(config)).enabled, true);
		const result = await page.request('advance', { us: 14000, runId }, 'cli');
		await assert.rejects(analysis({ op: 'disable' }, 'cli', 'stale'), /运行编号/);
		const report = await analysis({ op: 'report' });
		assert.equal(report.runId, runId);
		assert.equal(report.sheetVersion, result.sheetVersion);
		assert.equal(report.us, result.us);
		assert.equal(report.options.net, 'out');
		assert.equal(report.theory.ref, 'U1');
		assert.ok(report.pwm.cycles >= 4);
		assert.ok(Math.abs(report.pwm.hz - report.theory.hz) < 10);
		assert.ok(report.pwm.meanMa > 1);
		const r = report.branches.find(p => p.ref === 'R3');
		const load = result.loads.find(p => p.ref === 'R3');
		assert.ok(r.ma > 3 && r.drop > 1);
		const volts = net => report.nodes.find(row => row.net === net).v;
		assert.ok(Math.abs(volts('out') - volts('lamp') - r.drop) < 1e-6);
		assert.equal(r.ma, load.ma);
		assert.equal(r.drop, load.drop);
		assert.ok(Math.abs(r.ma - result.leds[0].ma) < 1e-6);
		const data = await analysis({ op: 'export', format: 'json' }, 'cli');
		const saved = JSON.parse(data.content);
		assert.equal(saved.summary.runId, runId);
		assert.equal(saved.points.length, report.count);
		assert.ok(saved.points.some(p => p.ma > 3) && saved.points.some(p => Math.abs(p.ma) < 0.01));
		await page.menu('analysisPwm');
		assert.equal(page.windows.get('preludeAnalysis-pwm')?.path, '/dist/analysis-pwm.html');
		await page.menu('analysisOff');
		assert.equal((await analysis({ op: 'state' }, 'cli')).enabled, false);
		await assert.rejects(analysis({ op: 'report' }), /采集/);
		const after = await page.request('status');
		assert.equal(after.runId, runId);
		assert.equal(after.sampleSeq, result.sampleSeq);
		assert.equal(after.hostClock.phase, 'paused');
		assert.equal(after.hostClock.us, result.us);
		assert.equal((await page.request('advance', { us: 100, runId })).us, result.us + 100);
		await page.request('stop', { runId });
		const restart = await page.request('start', { paused: true }, 'cli');
		assert.notEqual(restart.runId, runId);
		await assert.rejects(analysis(config), /运行编号/);
		assert.equal((await analysis({ op: 'state' }, 'cli', restart.runId)).enabled, false);
		await page.request('stop', { runId: restart.runId });
	}
	finally { await page.close(); }
});

test('普通原理图 LDO 带载，点击 N-MOS 控制开关后与图页命令共享续流、限流和恢复读数', async () => {
	const { launch } = await integratedHost();
	const { parts, add } = analogDrawing();
	add('U1','generic.ldo33',['5V','GND','reg']);
	add('C1','generic.capacitor',['reg','GND'],'1uF');
	add('R1','R',['reg','GND'],'330');
	add('SW1','SW',['reg','gate']);
	add('R2','R',['gate','GND'],'10k');
	add('Q1','generic.nmos',['gate','GND','sw']);
	add('L1','generic.inductor',['reg','coil'],'10mH');
	add('R3','R',['coil','sw'],'100');
	add('D1','generic.diode',['reg','sw']);
	const page = launch(localDisk(), { parts, wires: [] });
	try {
		const pre = await page.request('preflight');
		assert.equal(pre.ok, true, JSON.stringify(pre.issues));
		const { runId } = await page.request('start', { paused: true });
		const at = us => page.request('advance', { us, runId });
		const ma = (data, ref) => data.branches.find(b => b.ref === ref).ma;
		const volts = data => data.loads.find(b => b.ref === 'R1').drop;
		assert.ok(Math.abs(volts(await at(100)) - 3.3) < 0.01);
		await page.pick('SW1');
		const on = await at(200);
		assert.ok(Math.abs(ma(on,'L1') - 28.5) < 0.2);
		assert.equal(ma(on,'D1'), 0);
		await page.request('input', { ref:'SW1', name:'closed', value:0, runId });
		const off = await at(10);
		assert.ok(Math.abs(ma(off,'D1') - 25.1) < 0.2);
		assert.ok(Math.abs(ma(off,'D1') - ma(off,'L1')) < 0.001);
		await at(390);
		await page.request('input', { ref:'R1', name:'ohms', value:10, runId });
		const limited = await at(60);
		assert.ok(Math.abs(ma(limited,'U1') - 150) < 0.1);
		assert.ok(Math.abs(volts(limited) - 1.5) < 0.02);
		await page.request('input', { ref:'R1', name:'ohms', value:330, runId });
		assert.ok(Math.abs(volts(await at(60)) - 3.3) < 0.01);
		await page.request('stop', { runId });
		assert.deepEqual(page.frames, []);
	}
	finally { await page.close(); }
});

test('普通原理图 01 直接读电源符号、实体器件与导线，运行温控灯', async () => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), await examplePage('01-Temperature-LED'));
	try {
		const check = await page.request('preflight');
		assert.equal(check.ok, true, JSON.stringify(check.issues));
		await page.request('firmware', { ref: 'U1', example: 'thermal' });
		const { runId } = await page.request('start', { paused: true });
		const result = await page.request('advance', { us: 200000, runId });
		assert.equal(result.leds.length, 1);
		await page.request('stop', { runId });
	}
	finally { await page.close(); }
});

for (const model of ['buck', 'boost', 'opamp']) {
	test(`普通原理图 ${model} 使用同一控制条、开关、MCP 和 CLI 会话`, async () => {
		const { launch } = await integratedHost();
		const { parts, add } = analogDrawing();
		const circuit = JSON.parse(readFileSync(new URL(`../../../core/circuit/examples/${model}.json`, import.meta.url)));
		for (const p of circuit.parts) {
			const led = p.profile === 'xinglight.green';
			const kind = led ? 'LED' : p.profile === 'generic.resistor' ? 'R' : p.profile;
			const nets = led ? [p.terminals.A, p.terminals.K] : Object.values(p.terminals).map(n => n ?? '');
			add(p.ref, kind, nets, p.ohms?.toString() ?? (p.farads ? '22uF' : p.henries ? '470uH' : undefined));
		}
		const h = launch(localDisk(), { parts, wires: [] });
		try {
			const check = await h.request('preflight');
			assert.equal(check.ok, true, JSON.stringify(check.issues));
			await h.menu('clock');
			assert.ok(h.windows.has('preludeClock'), h.messages.join('\n'));
			const bar = (action, extra = {}) => h.control({ type: 'bar', project: h.project, frame: h.frame, runId: h.readings.runId, action, ...extra });
			await bar('startPrelude', { frame: 'another' });
			assert.equal((await h.request('status')).state, 'idle');
			await bar('startPrelude');
			assert.equal(h.readings.runState, 'running', h.messages.join('\n'));
			await bar('pausePrelude');
			const paused = await h.request('status');
			const { runId } = paused;
			assert.ok(runId);
			assert.equal(paused.state, 'paused');
			await bar('stopPrelude', { runId: 'stale' });
			const result = await h.request('advance', { us: 3000, runId });
			const output = data => Math.abs(data.loads.find(b => b.ref === 'R1').drop);
			assert.ok(Math.abs(output(result) - (model === 'boost' ? 5 : 3.3)) < 0.1, String(output(result)));
			assert.ok(result.leds[0].lit);
			assert.equal(result.runId, runId);
			if (model !== 'opamp') {
				await h.pick('SW1');
				const off = await h.request('advance', { us: 6000, runId }, 'cli');
				assert.ok(output(off) < output(result) - 1, String(output(off)));
			}
			await bar('step');
			assert.equal(h.readings.runId, runId);
			await h.request('resume', { runId }, 'cli');
			assert.equal(h.readings.runState, 'running');
			await bar('stopPrelude');
			assert.equal((await h.request('status')).state, 'idle');
			assert.deepEqual(h.frames, []);
		}
		finally { await h.close(); }
	});
}

test('普通原理图 Type-C 点按供电、AMS1117 压差、电子负载和外部控制使用同一个运行', async () => {
	const { launch } = await integratedHost();
	const { parts, add } = analogDrawing();
	add('J1','prelude.usb-c',['VBUS','GND']);
	add('VR1','ams.ams1117-33',['GND','3V3','VBUS']);
	add('R1','R',['3V3','GND'],'330');
	add('EL1','prelude.load',['3V3','GND']);
	const page = launch(localDisk(), { parts, wires: [] });
	try {
		const check = await page.request('preflight');
		assert.equal(check.ok, true, JSON.stringify(check.issues));
		const { runId } = await page.request('start', { paused:true });
		const at = () => page.request('advance', { us:100, runId });
		const input = (ref, name, value) => page.request('input', { ref, name, value, runId });
		const out = data => data.loads.find(b => b.ref === 'R1').drop;
		assert.ok(out(await at()) < 0.01);
		await page.doubleClick('J1');
		await page.control('snapshot');
		assert.ok(page.readings.panels.includes('lab-J1'));
		assert.ok(out(await at())<0.01);
		await page.pick('J1');
		await new Promise(done=>setTimeout(done,570));
		const on = await at();
		assert.ok(Math.abs(out(on)-3.3) < 0.01);
		assert.equal(on.branches.find(b => b.ref === 'VR1').status,'稳压');
		await input('EL1','closed',1);
		await input('EL1','value',200);
		const loaded = await at();
		assert.ok(loaded.branches.find(b => b.ref === 'VR1').ma > 209);
		await page.control('snapshot');
		assert.equal(page.readings.switches.find(p=>p.ref==='EL1').power.value,200);
		await page.doubleClick('EL1');
		await page.control('snapshot');
		const uid = 'lab-EL1';
		const slot = page.readings.panels.indexOf(uid);
		assert.ok(slot>=0);
		await page.control({type:'input',uid,slot,name:'value',value:50});
		assert.ok(Math.abs((await at()).branches.find(b=>b.ref==='EL1').ma-50)<0.01);
		await input('J1','closed',0);
		assert.ok(out(await at()) < 0.01);
		await page.request('stop', {runId});
		const restart = await page.request('start', { paused:true });
		assert.ok(out(restart) < 0.01);
		await page.control('snapshot');
		assert.equal(page.readings.switches.find(p=>p.ref==='EL1').power.value,100);
		await page.request('stop', {runId:restart.runId});
	}
	finally { await page.close(); }
});

test('普通原理图 · 同名电源符号只绑定一次，沿用、外部供电和仅网络的行为隔离', async () => {
	const { launch } = await integratedHost();
	const { parts, add } = analogDrawing();
	add('R1','R',['3V3','GND'],'330');
	const flags = ['B','A'].map((id,i) => ({ PrimitiveId:'flag'+id, ComponentType:'netflag', Net:'3V3', X:200+i*100, Y:100 }));
	const settings = new Map();
	const storage = {
		getExtensionUserConfig:key => structuredClone(settings.get(key)),
		setExtensionUserConfig(key,value) { settings.set(key,structuredClone(value)); return true; },
	};
	async function run(project, profile, expected) {
		const wires=[wrap({PrimitiveId:'w1',Line:[100,0,200,0,200,100,300,100],Net:''})];
		const page=launch(localDisk(),{parts,wires,flags,project,storage});
		try {
			const { rows } = await page.request('bindings');
			const [flag] = rows.filter(p=>p.ref==='@3V3');
			assert.equal(rows.length,2);
			assert.equal(flag.uid,'@rail-flagA');
			if (profile) {
				const bindings=Object.fromEntries(rows.map(p=>[p.uid,p.choice]));
				bindings[flag.uid]={profile,pins:{1:'1'},...(profile==='prelude.rail'&&{power:{volts:3.2,enabled:true}})};
				await page.request('apply',{bindings});
			}
			await page.menu('checkSchematic');
			const summary = page.messages.at(-1);
			if (expected === 0) {
				assert.match(summary, /仅连接网络.*3V3/);
				assert.doesNotMatch(summary, /供电设置/);
			}
			else assert.ok(summary.includes('3V3 ' + expected + ' V'), summary);
			assert.equal(summary.match(/3V3/g)?.length, 1);
			const {runId} = await page.request('start',{paused:true});
			const result = await page.request('advance',{us:100,runId});
			assert.ok(Math.abs(result.loads[0].drop-expected)<0.005,JSON.stringify(result.loads));
			await page.request('stop',{runId});
		} finally { await page.close(); }
	}
	await run('test','prelude.rail',3.2);
	flags.reverse();
	await run('test',undefined,3.2);
	await run('another',undefined,3.3);
	await run('test','prelude.net',0);
});

test('普通原理图 · 自有多脚 Type-C 手动绑定，未指定 CC 与数据脚保留，错误的双 VBUS 拒绝', async () => {
	const { launch } = await integratedHost();
	const { parts, add } = analogDrawing();
	add('J1','R',['VIN','GND','CC','VIN','DP']);
	const connector=parts[0];
	connector.OtherProperty={'Manufacturer Part':'USB-C-16P'};
	connector.pins.forEach((pin,i)=>{pin.PinNumber=['A4','B1','A5','B4','A6'][i];pin.PinName=['VBUS','GND','CC1','VBUS','D+'][i];});
	add('R1','R',['VIN','GND'],'100');
	const config = new Map();
	const storage = {
		getExtensionUserConfig:key=>structuredClone(config.get(key)),
		setExtensionUserConfig(key,value) { config.set(key,structuredClone(value)); return true; },
	};
	const page=launch(localDisk(),{parts,wires:[],storage});
	try {
		const original = structuredClone(connector);
		const { rows }=await page.request('bindings');
		const row=rows.find(p=>p.ref==='J1');
		assert.equal(row.origin,'auto');assert.equal(row.choice.profile,'ignore');
		const bindings=Object.fromEntries(rows.map(p=>[p.uid,p.choice]));
		bindings[row.uid]={profile:'prelude.usb-c',pins:{1:'A4',2:'B1'},power:{volts:9,enabled:true}};
		connector.pins[3].Net='OTHER';
		await assert.rejects(page.request('apply',{bindings}),/多个 VBUS/);
		connector.pins[3].Net='VIN';
		await page.request('apply',{bindings});
		const {runId}=await page.request('start',{paused:true});
		const {loads}=await page.request('advance',{us:100,runId},'cli');
		assert.ok(Math.abs(loads[0].drop-8.991)<0.001);
		await page.request('stop',{runId});
		assert.deepEqual(connector,original);
	} finally { await page.close(); }
});

test('普通原理图 · F429 完整封装导入 HEX 闭环降压，MCP 与 CLI 共用负载阶跃', async t => {
	const file = new URL('../../../lab/stm32-f4/buck.hex',import.meta.url);
	if (!existsSync(file)) return t.skip('请先运行 tools/check-power.sh 编译用户固件');
	const { fixture } = await import('../../../examples/f429/digital-power/circuit.mjs');
	const { device, target } = await import('../../../kernel/stm32f4/target.ts');
	const { circuit, models } = fixture();
	const { launch } = await integratedHost();
	const {parts,add}=analogDrawing();
	const power = new Map();
	for (const p of circuit.parts) {
		const cpu=p.ref==='U1';
		const spec=cpu?device:models.definition(p.profile);
		const nets=spec.pins.map(pin=>cpu&&target.power.includes(+pin.number)?'3V3'
			:cpu&&target.ground.includes(+pin.number)?'GND':p.terminals[pin.role]??'');
		add(p.ref,p.ohms?'R':spec.id,nets,p.ohms?.toString()??(p.farads?'47uF':p.henries?'470uH':undefined));
		if (cpu) {
			const chip = parts.at(-1);
			chip.OtherProperty = {'Manufacturer Part':device.match.mpn,'Supplier Part':device.match.lcsc};
			chip.pins.forEach((pin,i)=>{pin.PinName=spec.pins[i].label;});
		}
		if (p.power) power.set(p.ref,p.power);
	}
	const state=new Map();
	const storage={ getExtensionUserConfig:key=>structuredClone(state.get(key)), setExtensionUserConfig(key,value){state.set(key,structuredClone(value)); return true;} };
	const page=launch(localDisk(),{parts,wires:[],storage});
	try {
		const {rows}=await page.request('bindings');
		for (const row of rows) {
			if (row.ref==='U1') row.choice={profile:device.id,pins:Object.fromEntries(row.pins.map(pin=>[pin.number,pin.number]))};
			assert.ok(row.choice,row.reason);
		}
		const bindings=Object.fromEntries(rows.map(r=>[r.uid,{...r.choice,...(power.has(r.ref)&&{power:power.get(r.ref)})}]));
		await page.request('apply',{bindings});
		const image=readFileSync(file);
		await page.request('firmware',{ref:'U1',name:'buck.hex',size:image.length,hex:image.toString('hex'),offset:0});
		const {runId}=await page.request('start',{paused:true});
		const out=async us=>(await page.request('advance',{us,runId},'cli')).loads.find(p=>p.ref==='R5').drop;
		assert.ok(Math.abs(await out(16000)-2.5)<0.04);
		await page.request('input',{ref:'EL1',name:'closed',value:1,runId});
		const sag = await out(100);
		assert.ok(sag > 2.28 && sag < 2.42);
		assert.ok(Math.abs(await out(900)-2.5)<0.04);
		assert.ok(Math.abs(await out(9000)-2.5)<0.04);
		await page.request('stop',{runId});
	} finally { await page.close(); }
});
