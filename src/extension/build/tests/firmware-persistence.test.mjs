import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import JSZip from 'jszip';
import { labC3, labSht } from '../../src/lab-parts.ts';

const integrated = !!process.env.COSIM_TEST_INTEGRATED;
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
	const { version } = JSON.parse(readFileSync('extension.json'));
	const zip = await JSZip.loadAsync(readFileSync(process.env.COSIM_EEXT ?? `build/dist/local-simulide-cosim_v${version}.eext`));
	const asset = path => zip.file(path).async('uint8array');
	const bundle = await zip.file('dist/index.js').async('string');
	const load = compileFunction(`${bundle}\nreturn edaEsbuildExportName;`, ['eda', 'setTimeout', 'clearTimeout', 'URL']);

	// Re-evaluate the shipped entry point for every startup. Only the local
	// file API survives. No shared JS session, preference map or file picker.
	function launch(disk, { project = 'project', frame = 'lab', dual = false, rename = {} } = {}) {
		const { parts, wires } = drawing(dual);
		for (const part of parts)
			part.Designator = rename[part.PrimitiveId] ?? part.Designator;
		const sheet = wrap({ PrimitiveId: frame, ComponentType: 'sheet', OtherProperty: {} });
		const listeners = new Map();
		const topics = new Map();
		const messages = [];
		const frames = [];
		const windows = new Map();
		const reports = [];
		const h = { messages, frames, windows, reports };
		const bus = {
			subscribe(key, fn) {
				topics.set(key, fn);
				return { cancel: () => topics.delete(key) };
			},
			publish: (key, payload) => topics.get(key)?.(payload),
		};
		const register = (id, _, fn) => listeners.set(id, fn);
		const sdk = {
			dmt_Project: { getCurrentProjectInfo: () => ({ uuid: project }) },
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
			sch_SimulationEngine: { pushData: (_, data) => frames.push(JSON.parse(data)) },
			sch_PrimitiveComponent: {
				getAll: kind => [...(kind ? [] : [sheet]), ...parts.map(wrap)],
				getAllPrimitiveId: () => [frame],
				getAllPinsByPrimitiveId: id => parts.find(p => p.PrimitiveId === id).pins.map(wrap),
			},
			sch_PrimitiveWire: { getAll: () => wires },
			sch_SelectControl: { getAllSelectedPrimitives_PrimitiveId: () => [] },
			sys_MessageBus: bus,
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
			sys_Storage: { getExtensionUserConfig: () => undefined, setExtensionUserConfig: () => true },
			sys_Dialog: { showInformationMessage: text => messages.push(text) },
			sys_Message: { showToastMessage: text => messages.push(text) },
		};
		for (const kind of ['Attribute', 'Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Text'])
			sdk[`sch_Primitive${kind}`] = { getAll: () => [] };
		bus.subscribe('esp-cosim-telemetry-v51', (data) => {
			h.readings = data;
		});
		h.control = cmd => bus.publish('esp-cosim-control-v51', cmd);
		h.request = async (method, params = {}) => {
			let reply;
			const task = bus.subscribe('eda-cosim-reply-v1', (data) => {
				reply = data;
			});
			await bus.publish('eda-cosim-request-v1', { id: 'test', method, params: { frame, ...params } });
			task.cancel();
			assert.ok(reply?.ok, reply?.error || messages.join('\n'));
			return reply.data;
		};
		h.files = async () => Object.fromEntries((await h.request('status')).controllers.map(c => [c.ref, c.file]));
		h.start = async () => {
			await h.pull('SESSION_START', { netlist });
			await h.control('snapshot');
			assert.equal(h.readings?.phase, 'running', messages.join('\n'));
		};
		h.write = async (ref, action) => {
			const uid = `lab-${ref}`;
			await h.control({ type: 'select', uid });
			await h.control({ type: 'firmware', uid, action });
		};
		h.patch = async (bytes) => {
			const topic = 'esp-cosim-build-update';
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
		const api = () => load(sdk, (fn) => {
			h.tick = fn;
			return 1;
		}, () => { h.tick = undefined; });
		api().activate('onStartupFinished');
		h.stop = () => api().stop();
		h.import = async (name, bytes) => {
			h.local = new File([bytes], name);
			await api().runLocal();
			h.local = undefined;
		};
		return h;
	}
	return { launch, old: await asset('dist/sensor.bin'), thermal: await asset('dist/thermal.bin') };
}

test('本机固件 · 独立页重启、按地址写入、隔离及失败恢复', { skip: !integrated }, async (t) => {
	const { launch, old, thermal } = await integratedHost();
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
		// No status or double-click before the first native START.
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
		assert.ok(fresh.frames.at(-1)['Led-20'][0][1] > 0);
		await fresh.pull('SESSION_STOP', {});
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
			await h.pull('SESSION_STOP', {});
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
			const window = h.windows.get(`espCosimLog${owner.slot}`);
			assert.equal(window.path, `/dist/log-${owner.slot}.html`);
			assert.ok(window.title.startsWith(owner.uid.slice(4)));
		}
		const first = h.windows.get('espCosimLog0');
		const next = h.windows.get('espCosimLog1');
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
		assert.ok(h.windows.delete('espCosimFirmware'));
		assert.ok(h.windows.delete('espCosimFirmware1'));
		for (const { slot, uid } of [a, b]) {
			await h.control({ type: 'export', startedAt: h.readings.startedAt, format: 'jsonl', slot });
			const report = h.reports[slot];
			const ref = uid.slice(4);
			assert.ok(report.name.startsWith(`esp-log-${ref}-`));
			assert.deepEqual(JSON.parse(report.content.split('\n')[0]).controller, { uid, ref });
		}
		await h.pull('SESSION_STOP', {});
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
