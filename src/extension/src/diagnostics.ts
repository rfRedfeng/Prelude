import { nativePlaybackAvailable } from './engine-router.ts';
import config from '../extension.json' with { type: 'json' };
import { createAssetReader } from '../../core/registry/resources.ts';
import { localFlash } from './firmware-bank.ts';
import { lab } from './instrument-library.ts';

async function inspect() {
	const issues: string[] = [];
	const api = {
		files: typeof eda.sys_FileSystem?.getExtensionFile === 'function',
		page: typeof eda.sch_PrimitiveComponent?.getAll === 'function',
		events: typeof eda.sch_Event?.addPrimitiveEventListener === 'function',
		bus: typeof eda.sys_MessageBus?.publish === 'function',
		wasm: typeof WebAssembly !== 'undefined',
		digest: !!globalThis.crypto?.subtle,
		storage: typeof eda.sys_Storage?.getExtensionUserConfig === 'function' && typeof eda.sys_Storage?.setExtensionUserConfig === 'function',
	};
	for (const [name, ok] of Object.entries(api)) if (!ok) issues.push('宿主能力不可用 · ' + name);
	let checked = 0;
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
		if (manifest.uuid !== config.uuid || manifest.version !== config.version || lock.version !== config.version)
			issues.push('安装身份或版本不一致');
		const reader = createAssetReader(lock.assets, async name => new Uint8Array(await (await read('dist/' + name)).arrayBuffer()));
		for (const id of ['c3.wasm', 'stm32f103.wasm', 'stm32f429.wasm', 'thermal.bin', 'pwm-layout-c3.bin', 'cat-typing-c3.bin', 'f429-bus-display.bin', 'example-layouts.json']) {
			if (!lock.assets.some((r: { id: string }) => r.id === id)) issues.push('缺少登记 · ' + id);
		}
		if (api.digest) {
			for (const { id } of lock.assets) {
				try {
					const data = await reader(id);
					if (id.endsWith('.wasm') && !WebAssembly.validate(Uint8Array.from(data))) throw Error('无效引擎');
					checked++;
				} catch { issues.push('资源读取或校验失败 · ' + id); }
			}
		}
	} catch { issues.push('无法读取完整资源清单，请重新导入经过校验的安装包'); }
	let flashDirectory = false;
	try { flashDirectory = !!localFlash() && !!await eda.sys_FileSystem.getEdaPath(); }
	catch { /* External file access is optional. Never export the directory. */ }
	const playbackEvents = typeof eda.sch_Event?.addSimulationEnginePullEventListener === 'function';
	const playbackMenu = typeof eda.sys_HeaderMenu?.replaceHeaderMenus === 'function';
	const playbackState = typeof eda.sch_SimulationEngine?.pushData === 'function';
	return { flashDirectory, nativePlaybackAvailable: nativePlaybackAvailable(), playbackEvents, playbackMenu, playbackState, name: config.name, uuid: config.uuid, version: config.version,
		editor: eda.sys_Environment?.getEditorCurrentVersion?.() ?? '未知', api, checked, issues, ok: !issues.length };
}

export async function selfCheck() {
	const r = await inspect();
	return eda.sys_Dialog.showInformationMessage(
		`Prelude ${r.version} · EDA ${r.editor} · 已核验 ${r.checked} 项资源\n` + (r.ok ? '自检通过' : r.issues.slice(0, 6).join('\n')) + '\n' + (r.playbackEvents ? '可监听 EDA 原生播放事件。' : '未检测到宿主仿真事件接口。') + (r.nativePlaybackAvailable ? '可请求原生播放联动，启动后请核对顶部时间与灯体。' : '原生反控不可用。主控面板、Prelude 运行菜单和图页命令仍共用时钟。')
		+ (r.flashDirectory ? '' : '\n本机目录不可用，内置示例可记住选择，自选固件仅本次会话有效。'),
		'Prelude 环境自检');
}

export async function diagnose() {
	const report = await inspect();
	try {
		await eda.sys_FileSystem.saveFile(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), 'Prelude-diagnostics.json');
	} catch { eda.sys_Message.showToastMessage('诊断报告未保存，请检查保存位置及写入权限'); }
}
