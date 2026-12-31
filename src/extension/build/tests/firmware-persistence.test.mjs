import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import JSZip from 'jszip';
import { examplePage } from './example-page.mjs';
import { labC3, labSht } from '../../src/lab-parts.ts';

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
	function launch(disk, { project = 'project', frame = 'lab', dual = false, rename = {}, parts: imported, wires: lines, storage } = {}) {
		const { parts, wires } = imported ? { parts: imported, wires: lines } : drawing(dual);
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
		const h = { messages, frames, windows, reports, guides, states: [], project, frame };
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
			dmt_SelectControl: { getCurrentDocumentInfo: () => undefined },
			dmt_EditorControl: { getSplitScreenTree: () => ({ tabs: [{ tabId: `${frame}@${project}`, documentType: 9 }] }) },
			dmt_Event: { addEditorTabEventListener: (_, event, fn) => { h.close = () => fn(event, { tabId: `${frame}@${project}` }); } },
			lib_LibrariesList: { getSystemLibraryUuid: () => 'system', registerExtendLibrary: () => 'addon' },
			sch_Event: {
				isEventListenerAlreadyExist: id => listeners.has(id),
				addMouseEventListener: register,
				addPrimitiveEventListener: register,
				addSimulationEnginePullEventListener: (id, kind, fn) => {
					register(id, kind, fn);
					h.pull = fn;
				},
				removeEventListener: id => listeners.delete(id),
			},
			sch_SimulationEngine: { pushData: (type, data) => {
				if (type === 'SESSION_STATE') {
					h.states.push(data.state);
					if (h.echo) h.pull('SESSION_STATE_QUERY', {});
					return;
				}
				frames.push(JSON.parse(data));
			} },
			sch_PrimitiveComponent: {
				get: (id) => {
					const part = parts.find(p => p.PrimitiveId === id);
					return part && wrap(part);
				},
				getAll: kind => [...(kind ? [] : [sheet]), ...parts.map(wrap)],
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
		let reqSeq = 0;
		h.request = async (method, params = {}) => {
			let reply;
			const id = `test-${++reqSeq}`;
			const task = bus.subscribe('prelude-reply-v2', (data) => {
				reply = data;
			});
			await bus.publish('prelude-request-v2', { protocolVersion: 2, id, actionId: id, origin: 'mcp', method, params: { frame, ...params } });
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
			if (compatibility) await h.pull('SESSION_START', { netlist });
			else await api().startPrelude();
			await h.control('snapshot');
			assert.equal(h.readings?.phase, 'running', messages.join('\n'));
		};
		h.end = () => compatibility ? h.pull('SESSION_STOP', {}) : api().stopPrelude();
		h.pause = () => compatibility ? h.pull('SESSION_PAUSE', {}) : api().pausePrelude();
		h.resume = () => compatibility ? h.pull('SESSION_RESUME', {}) : api().resumePrelude();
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
		h.nativeCommands = (dispatch) => {
			sdk.sys_Environment = { getEditorCurrentVersion: () => '4.1.128' };
			listeners.set('da6f02cde1cd4384abe56140588973b1.sim-engine-monitor', true);
			sdk.sys_Window.openUI = dispatch;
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
		assert.equal(typeof h.pull, 'function', '有事件接口时应能跟随播放');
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
		if (compatibility) assert.ok(fresh.frames.at(-1)['Led-20'][0][1] > 0);
		else assert.equal(fresh.frames.length, 0, '独立包不得写入宿主仿真输出');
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
		await assert.rejects(page.request('preflight'));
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

test('宿主启停与面板共用图页求解器，重复事件不重启，其他项目无法控制', async (t) => {
	const { launch } = await integratedHost();
	const disk = localDisk();
	const first = launch(disk);
	await first.write('U1', 'thermalDemo');
	await first.close();
	const page = launch(disk);
	t.after(() => page.stop());
	await page.pull('SESSION_START', { fileContent: netlist });
	await page.tick();
	const initial = await page.request('result');
	assert.equal(initial.control, 'eda', page.messages.join(' / '));
	assert.ok(initial.us > 0 && initial.loads.length > 0);
	assert.equal(page.readings.followHost, true);
	assert.equal(page.header, 'Prelude · 运行中');
	assert.deepEqual(page.actions, ['pausePrelude', 'stopPrelude']);
	await page.pull('SESSION_START', { netlist });
	await page.pull('SESSION_PAUSE', {});
	assert.equal((await page.request('status')).hostClock.phase, 'paused');
	await page.tick();
	assert.equal((await page.request('result')).us, initial.us);
	assert.deepEqual(page.states, []);
	const button = action => page.control({ type: 'transport', uid: 'lab-U1', slot: 0, action });
	await button('resumePrelude');
	assert.equal((await page.request('status')).hostClock.phase, 'running');
	assert.deepEqual(page.actions, ['pausePrelude', 'stopPrelude']);
	await page.menu('pausePrelude');
	assert.equal(page.header, 'Prelude · 已暂停');
	assert.deepEqual(page.actions, ['resumePrelude', 'stopPrelude', 'step']);
	assert.equal(page.readings.phase, 'paused');
	assert.equal((await page.request('status')).hostClock.phase, 'paused');
	assert.deepEqual(page.states, ['RUNNING', 'PAUSED']);
	assert.match(page.messages.at(-1), /原生引擎/);
	await page.pull('SESSION_RESUME', {});
	await page.tick();
	assert.ok((await page.request('result')).us > initial.us);
	for (const [project, frame] of [['other', 'lab'], ['project', 'wrong']]) {
		await page.control({ type: 'engine', kind: 'SESSION_STOP', data: {}, frame, project });
		assert.equal((await page.request('status')).hostClock.phase, 'running');
	}
	await button('stopPrelude');
	assert.equal((await page.request('status')).hostActive, false);
	assert.equal(page.header, 'Prelude');
	assert.deepEqual(page.actions, ['startPrelude']);
	assert.deepEqual(page.states, ['RUNNING', 'PAUSED', 'STOPPED']);
	await page.pull('SESSION_STOP', {});
	page.states.length = 0;
	page.echo = true;
	await page.menu('startPrelude');
	await page.tick();
	const local = await page.request('result');
	assert.equal(local.control, 'menu');
	assert.deepEqual(page.states, ['RUNNING']);
	await page.pull('SESSION_PAUSE', {});
	await page.pull('SESSION_PAUSE', {});
	await page.tick();
	assert.equal((await page.request('status')).hostClock.phase, 'paused');
	assert.equal((await page.request('result')).us, local.us);
	await page.pull('SESSION_STATE_QUERY', {});
	assert.deepEqual(page.states, ['RUNNING', 'PAUSED']);
	await page.pull('SESSION_RESUME', {});
	await page.pull('SESSION_START', { netlist });
	assert.equal((await page.request('result')).us, local.us);
	assert.equal((await page.request('result')).control, 'menu');
	for (const key of ['project', 'frame']) {
		const before = page[key];
		page[key] = 'other';
		await page.pull('SESSION_PAUSE', {});
		await page.pull('SESSION_STOP', {});
		page[key] = before;
		assert.equal((await page.request('status')).hostClock.phase, 'running');
	}
	await page.pull('SESSION_START', { netlist });
	await page.pull('SESSION_STOP', {});
	assert.equal((await page.request('status')).hostActive, false);
	await page.pull('SESSION_STATE_QUERY', {});
	assert.deepEqual(page.states, ['RUNNING', 'PAUSED', 'STOPPED']);
	await page.control('startPrelude');
	await page.pull('SESSION_STOP', {});
	assert.equal((await page.request('status')).hostActive, false, '面板启动后无需等待顶部 START');
	const mcpStarted = await page.request('start', { paused: true });
	assert.ok(mcpStarted.runId);
	// Under the unified runtime, host events act on the SAME runId.
	await page.pull('SESSION_START', { netlist });
	assert.equal((await page.request('status')).runId, mcpStarted.runId);
	await page.pull('SESSION_RESUME', {});
	assert.equal((await page.request('status')).state, 'running');
	await page.pull('SESSION_PAUSE', {});
	assert.equal((await page.request('status')).state, 'paused');
	await page.pull('SESSION_STOP', {});
	assert.equal((await page.request('status')).running, false);
	assert.equal((await page.request('status')).state, 'idle');
	const beforeMcp = page.states.length;
	await button('debugStart');
	assert.ok(page.readings.debug?.pc);
	for (const kind of ['SESSION_START', 'SESSION_STOP', 'SESSION_STATE_QUERY']) await page.pull(kind, { netlist });
	assert.ok(page.readings.debug?.pc);
	await button('debugStop');
	assert.equal(page.states.length, beforeMcp);
	assert.ok(page.frames.some(f => Array.isArray(f['Led-20']) && f['Led-20'].length > 0), '独立版启用原生输出后应推送 Led-20 STREAM_DATA');
});

test('原生 SESSION_START 推送 STREAM_DATA，暂停时电阻变更立即重算并刷新 LED 帧', async (t) => {
	const { launch } = await integratedHost();
	const disk = localDisk();
	const first = launch(disk);
	await first.write('U1', 'thermalDemo');
	await first.close();
	const page = launch(disk);
	t.after(() => page.stop());
	await page.pull('SESSION_START', { fileContent: netlist });
	await page.control({ type: 'select', uid: 'lab-TH1' });
	await page.control({ type: 'input', uid: 'lab-TH1', name: 'temperature', value: 30 });
	const line = 'THERMO: T=30.00 C GPIO7=1 LED=ON';
	for (let i = 0; i < 120 && !page.readings.uart.includes(line); i++) {
		await page.tick();
		await page.control('snapshot');
	}
	assert.ok(page.readings.uart.includes(line), page.readings.uart.slice(-500));
	assert.ok(page.readings.leds[0].lit);
	assert.ok(page.frames.some(f => Array.isArray(f['Led-20']) && f['Led-20'].some(([, v]) => Number(v) > 0)), 'Led-20 应收到非零原生亮度帧');
	await page.pull('SESSION_PAUSE', {});
	const beforeFrames = page.frames.length;
	const resistor = (await page.request('result')).loads[0];
	assert.ok(resistor, '需要可调限流电阻');
	await page.request('input', { ref: resistor.ref, name: 'ohms', value: resistor.r * 10 });
	assert.ok(page.frames.length > beforeFrames, '暂停时变更阻值应立即推送新的 STREAM_DATA 帧');
	assert.ok(Array.isArray(page.frames.at(-1)['Led-20']) && page.frames.at(-1)['Led-20'].length > 0);
	await page.pull('SESSION_STOP', {});
	const stoppedFrames = page.frames.length;
	await page.tick();
	assert.equal(page.frames.length, stoppedFrames, '停机后不得继续推送 STREAM_DATA');
});

test('02 交叉控制回归：触点去重、开关换序、MCP 先启接入原生网表', async (t) => {
	const { launch } = await integratedHost();
	const make = async (order = [1, 2]) => {
		const page = launch(localDisk(), await examplePage('02-PWM-Instruments'));
		t.after(() => page.close());
		await page.request('firmware', { ref: 'U1', example: 'pwm' });
		const start = () => page.pull('SESSION_START', {
			netlist: '<circuit><item itemtype="Led" CircId="Led-20" Designator="LED1"/>'
				+ order.map(i => `<item itemtype="Switch" CircId="Switch-${39 + i}" Designator="SW${i}" Checked="false"/>`).join('') + '</circuit>',
		});
		const native = (index, closed) => page.pull('COMPONENT_UPDATE', {
			updateCirID: 'Switch-' + (39 + index), attrInput: 'Checked', updateValueStr: closed,
		});
		const tick = async (us) => {
			const target = (await page.request('result')).us + us;
			for (let i = 0; i < 1000; i++) {
				await page.tick();
				const r = await page.request('result');
				if (r.us >= target) return r;
			}
			assert.fail('仿真时钟未推进');
		};
		return { page, start, native, tick };
	};
	// 1) Native start -> MCP closes SW2 -> native opens SW2.
	const a = await make();
	await a.start();
	await a.native(1, true);
	await a.tick(250000);
	await a.page.request('input', { ref: 'SW2', name: 'closed', value: 1 });
	assert.equal((await a.tick(30000)).leds.find(l => l.ref === 'LED1').ma, 0);
	await a.native(2, false);
	assert.ok((await a.tick(30000)).leds.find(l => l.ref === 'LED1').ma > 3.5);
	// 2) Swapped switch order with explicit Designator still hits SW1.
	const b = await make([2, 1]);
	await b.start();
	await b.native(1, true);
	const rb = await b.tick(250000);
	assert.deepEqual(Object.fromEntries(rb.switches.map(s => [s.ref, s.closed])), { SW1: true, SW2: false });
	// 3) MCP starts first, late host SESSION_START attaches onto same runId.
	const c = await make();
	const { runId } = await c.page.request('start', { paused: true });
	await c.page.request('advance', { us: 250000, runId });
	await c.start();
	await c.page.pull('SESSION_RESUME', {});
	await c.native(2, true);
	const rc = await c.tick(30000);
	assert.equal(rc.runId, runId);
	assert.deepEqual(Object.fromEntries(rc.switches.map(s => [s.ref, s.closed])), { SW1: false, SW2: true });
	assert.ok(c.page.frames.length > 0);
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

test('宿主启动 04 走真实工程接线和内置 F429，空网表失败后可重启', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk(), await examplePage('04-Bus-Display'));
	t.after(() => page.stop());
	await page.request('firmware', { ref: 'U1', example: 'buses' });
	await page.pull('SESSION_START', {});
	assert.equal((await page.request('status')).hostActive, false);
	await page.pull('SESSION_STOP', {});
	await page.pull('SESSION_START', { netlist: '<circuit/>' });
	for (let i = 0; i < 3000 && (await page.request('status')).hostClock?.us < 250000; i++) await page.tick();
	const result = await page.request('result');
	assert.equal(result.control, 'eda', page.messages.join(' / '));
	assert.equal(result.loads.length, 6);
	assert.ok(result.us >= 250000, String(result.us));
	assert.equal(result.displays[0].on, true);
	assert.ok(result.displays[0].writes > 0);
	assert.deepEqual(result.storage.map(f => f.erases), [1]);
	await page.pull('SESSION_STOP', {});
	assert.equal((await page.request('status')).hostActive, false);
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
			{ parts: board.parts.map(p => p === chip ? { ...p, PrimitiveId: 'new-chip' } : p) },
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

test('4.1.128 菜单和 MCP 等待同图宿主回执，顶部暂停后继续沿用同一轮', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk());
	t.after(() => page.close());
	await page.write('U1', 'thermalDemo');
	const commands = [];
	let paused = false;
	page.nativeCommands(async (command) => {
		commands.push(command);
		const event = command === 'stop_sim' ? 'SESSION_STOP' : command === 'pause_sim' ? 'SESSION_PAUSE' : paused ? 'SESSION_RESUME' : 'SESSION_START';
		paused = command === 'pause_sim';
		await page.pull(event, { netlist: netlist.replace('Led-20"', 'Led-20" label="Led-20"') });
	});
	const { runId } = await page.request('start', { paused: true });
	assert.equal((await page.request('status')).nativePlayback, 'paused');
	assert.equal((await page.request('advance', { runId, us: 30000 })).us, 30000);
	assert.ok(page.frames.at(-1)['Led-20']);
	await page.menu('resumePrelude');
	await page.tick();
	const last = page.frames.at(-1)['Led-20'];
	const pushes = page.frames.length;
	await page.pull('SESSION_PAUSE', {});
	assert.equal(page.frames.length, pushes + 1);
	assert.deepEqual(page.frames.at(-1)['Led-20'], last);
	paused = true;
	const before = await page.request('result');
	assert.equal(before.state, 'paused');
	assert.equal(before.runId, runId);
	assert.ok(before.us > 30000);
	await page.request('resume', { runId });
	await page.request('pause', { runId });
	await page.control({ type: 'transport', uid: 'lab-U1', slot: 0, action: 'stopPrelude' });
	assert.equal((await page.request('status')).state, 'idle');
	assert.deepEqual(commands, ['start_sim', 'pause_sim', 'start_sim', 'start_sim', 'pause_sim', 'stop_sim']);
	await page.pull('SESSION_START', { netlist });
	const native = await page.request('status');
	assert.equal(native.hostClock.control, 'eda');
	await page.request('stop', { runId: native.runId });
	assert.equal(commands.at(-1), 'stop_sim');
	assert.equal((await page.request('status')).nativePlayback, 'detached');
});

test('原生拒绝启动可重试，关闭正在联动的图页只发一次停止', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk());
	t.after(() => page.close());
	await page.write('U1', 'thermalDemo');
	page.nativeCommands(async () => { throw Error('cancel'); });
	await assert.rejects(page.request('start'), /EDA 未确认/);
	assert.equal((await page.request('status')).state, 'idle');
	const commands = [];
	page.nativeCommands(async (command) => {
		commands.push(command);
		await page.pull(command === 'stop_sim' ? 'SESSION_STOP' : 'SESSION_START', { netlist });
	});
	const { runId } = await page.request('start');
	assert.equal((await page.request('close_page')).stoppedRunId, runId);
	assert.deepEqual(commands, ['start_sim', 'stop_sim']);
});

test('原生停止未确认时停下本地联算且不报告成功', async (t) => {
	const { launch } = await integratedHost();
	const page = launch(localDisk());
	t.after(() => page.close());
	await page.write('U1', 'thermalDemo');
	page.nativeCommands(async (command) => {
		if (command === 'stop_sim') throw Error('cancel');
		await page.pull('SESSION_START', { netlist });
	});
	const { runId } = await page.request('start');
	await assert.rejects(page.request('stop', { runId }), /原生停止未确认/);
	assert.equal((await page.request('status')).state, 'idle');
});
