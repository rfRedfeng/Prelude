import { espAssets } from '../../kernel/ESP/peripherals.ts';
import machineAssets from '../../kernel/stm32/machine/assets.json' with { type: 'json' };
import config from '../extension.json' with { type: 'json' };
import { createAssetReader } from '../../core/registry/resources.ts';
import { localFlash } from './firmware-bank.ts';
import { lab } from './instrument-library.ts';

// The expected inventory is independent of the installed resource lock.
// Never resolve an arbitrary path or echo unknown manifest data in a report.
const runtimeFiles = new Set([
	...espAssets, ...Object.keys(machineAssets), 'stm-family.wasm', 'cpu.wasm', 'sht31.wasm',
	'stm32f103.wasm', 'stm32f429.wasm', 'stm32f1-density.wasm', 'stm32f4-density.wasm',
	'leds.bin', 'sensor.bin', 'thermal-s3.bin', 'thermal-stm32f103.bin', 'mqtt-at.bin', 'mqtt-map.bin', 'mqtt-text.bin',
	'thermal.bin', 'pwm-layout-c3.bin', 'cat-typing-c3.bin', 'f429-bus-display.bin', 'example-layouts.json',
]);

function panelFiles() {
	const files = ['analysis', 'bindings', 'clock', 'com', 'firmware', 'meter', 'mqtt', 'pid-device', 'pin-guide', 'quick-probe', 'circuit-laws']
		.map(name => `iframe/${name}.html`);
	for (const view of ['voltage', 'current', 'power']) files.push(`dist/view-${view}.html`);
	for (const tool of ['static', 'transient', 'sweep', 'pwm', 'pid', 'plant', 'bus', 'report'])
		files.push(`dist/analysis-${tool}.html`);
	for (const kind of ['panel', 'log', 'scope', 'analyzer', 'com', 'mqtt']) {
		for (let slot = kind === 'panel' ? 1 : 0; slot < 16; slot++) files.push(`dist/${kind}-${slot}.html`);
	}
	return files;
}

async function inspect() {
	const issues: string[] = [];
	const api = {
		markers: typeof eda.dmt_EditorControl?.generateIndicatorMarkers === 'function'
			&& typeof eda.dmt_EditorControl?.removeIndicatorMarkers === 'function',
		wires: typeof eda.sch_PrimitiveWire?.getAll === 'function',
		netlist: typeof eda.sch_ManufactureData?.getNetlistFile === 'function',
		controls: typeof eda.sys_IFrame?.openIFrame === 'function',
		files: typeof eda.sys_FileSystem?.getExtensionFile === 'function',
		page: typeof eda.sch_PrimitiveComponent?.getAll === 'function',
		events: typeof eda.sch_Event?.addPrimitiveEventListener === 'function',
		bus: typeof eda.sys_MessageBus?.publish === 'function',
		wasm: typeof WebAssembly !== 'undefined',
		digest: !!globalThis.crypto?.subtle,
		storage: typeof eda.sys_Storage?.getExtensionUserConfig === 'function' && typeof eda.sys_Storage?.setExtensionUserConfig === 'function',
	};
	for (const [name, ok] of Object.entries(api)) if (!ok) issues.push('宿主能力不可用 · ' + name);
	let checked = 0, panelsChecked = 0;
	try {
		if (!await lab.install()) issues.push('扩展库未注册，请启用扩展并重启客户端');
	} catch { issues.push('无法连接器件库，请核对系统库'); }
	try {
		const read = async (name: string) => {
			const file = await eda.sys_FileSystem.getExtensionFile(name);
			if (!file) throw Error('未找到资源');
			return file;
		};
		const manifest = JSON.parse(await (await read('extension.json')).text());
		const lock = JSON.parse(await (await read('dist/resources.json')).text());
		if (manifest.uuid !== config.uuid || manifest.name !== config.name || manifest.version !== config.version
			|| manifest.entry !== config.entry || lock.version !== config.version)
			issues.push('安装身份或版本不一致，请重新导入同一版本完整安装包');
		const panels = lock.panels;
		const paths = panelFiles();
		if (!panels || typeof panels !== 'object' || Array.isArray(panels))
			issues.push('缺少面板资源清单，请重新导入当前版本完整安装包');
		else {
			if (Object.keys(panels).some(path => !paths.includes(path))) issues.push('存在未知面板登记，请核对安装包来源');
			for (const path of paths) {
				const expected = panels[path];
				if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
					issues.push('面板摘要无效或缺少登记 · ' + path);
					continue;
				}
				if (!api.digest) continue;
				try {
					const file = await read(path);
					const digest = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer());
					const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
					if (!file.size || actual !== expected) throw Error('面板摘要不一致');
					panelsChecked++;
				}
				catch { issues.push('面板缺失或损坏 · ' + path); }
			}
		}
		const reader = createAssetReader(lock.assets, async name => new Uint8Array(await (await read('dist/' + name)).arrayBuffer()));
		for (const id of runtimeFiles) {
			if (!lock.assets.some((r: { id: string }) => r.id === id)) issues.push('缺少登记 · ' + id);
		}
		if (lock.assets.some((r: { id: string }) => !runtimeFiles.has(r.id))) issues.push('存在未知运行资源，请核对安装包来源');
		if (api.digest) {
			for (const { id } of lock.assets) {
				if (!runtimeFiles.has(id)) continue;
				try {
					const data = await reader(id);
					// The reader has already made and checked a private copy.
					if (id.endsWith('.wasm') && !WebAssembly.validate(data as Uint8Array<ArrayBuffer>)) throw Error('无效引擎');
					checked++;
				} catch { issues.push('资源读取或校验失败 · ' + id); }
			}
		}
	} catch { issues.push('无法读取完整资源清单，请重新导入经过校验的安装包'); }
	let flashDirectory = false;
	try { flashDirectory = !!localFlash() && !!await eda.sys_FileSystem.getEdaPath(); }
	catch { /* External file access is optional. Never export the directory. */ }
	let editor = '未知';
	try {
		const version = eda.sys_Environment?.getEditorCurrentVersion?.();
		if (typeof version === 'string' && /^v?\d+(?:\.\d+){1,3}$/i.test(version)) editor = version;
	}
	catch { /* Older hosts may not provide a version. */ }
	const recovery = !issues.length ? undefined
		: '请保存图纸，确认客户端与扩展版本，重新导入经校验的完整安装包，重启 EDA 后再次自检。';
	return { flashDirectory, name: config.name, uuid: config.uuid, version: config.version,
		editor, api, checked, panelsChecked, recovery, issues, ok: !issues.length };
}

// Share one in-flight inventory walk. Never cache a completed check across
// installation changes, or keep the resource byte arrays alive.
let inspection: ReturnType<typeof inspect> | undefined;
function inventory() {
	return inspection ??= inspect().finally(() => { inspection = undefined; });
}

export async function selfCheck() {
	const r = await inventory();
	return eda.sys_Dialog.showInformationMessage(
		`Prelude ${r.version} · EDA ${r.editor} · 已核验 ${r.checked} 项运行资源、${r.panelsChecked} 个面板文件\n`
		+ (r.ok ? '自检通过' : r.issues.slice(0, 6).join('\n') + '\n' + r.recovery) + '\n请在普通原理图使用 Prelude → 联算控制条。'
		+ (r.flashDirectory ? '' : '\n本机目录不可用，内置示例可记住选择，自选固件仅本次会话有效。'),
		'Prelude 环境自检');
}

export async function diagnose() {
	const report = await inventory();
	try {
		await eda.sys_FileSystem.saveFile(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), 'Prelude-diagnostics.json');
	} catch { eda.sys_Message.showToastMessage('诊断报告未保存，请检查保存位置及写入权限'); }
}
