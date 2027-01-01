export { readings } from './readings.ts';

export const panelId = 'preludeFirmware';
export const telemetry = 'prelude-telemetry-v1';
export const clockId = 'preludeClock';

async function openPanel(path: string, width: number, height: number, id: string,
	options: Parameters<typeof eda.sys_IFrame.openIFrame>[4]) {
	// An editor tab can still be running the removed extension after an upgrade.
	// Check its own file store before asking the host to open a missing iframe.
	const files = eda.sys_FileSystem;
	if (typeof files?.getExtensionFile === 'function') {
		const readable = async (name: string) => {
			try { return !!(await files.getExtensionFile(name))?.size; }
			catch { return false; }
		};
		if (!await readable(path.slice(1))) {
			if (!await readable('extension.json'))
				throw new Error('当前窗口读不到扩展清单，可能仍在使用旧版。请保存工程，完全退出并重启 EDA，再从 Prelude 菜单打开');
			throw new Error(`读不到 ${path}。请运行 Prelude → 帮助 → 环境自检，重新导入完整安装包后重启 EDA`);
		}
	}
	try {
		if (await eda.sys_IFrame.openIFrame(path, width, height, id, options))
			return true;
	}
	catch { /* Some clients reject instead of returning false. */ }
	throw new Error(`EDA 未能打开 ${path}。请关闭旧面板并重试，仍失败时保存工程并重启 EDA`);
}

export async function openClock() {
	const frame = eda.sys_IFrame;
	if (await frame.isIFrameAlreadyExist(clockId) && await frame.showIFrame(clockId))
		return true;
	const viewport = eda.sys_Window.getViewportSize();
	const width = Math.min(525, viewport.width - 24);
	return frame.openIFrame('/iframe/clock.html', width, width < 424 ? 86 : 58, clockId, {
		title: 'Prelude · 原理图联算',
		grayscaleMask: false,
		minimizeButton: true,
		minimizeStyle: 'collapsed',
		x: Math.max(0, Math.round((viewport.width - width) / 2)),
		y: 92,
	});
}

export const logId = (slot: number) => `preludeLog${slot}`;

export async function openLog(slot: number, ref: string) {
	const id = logId(slot);
	const api = eda.sys_IFrame;
	if (await api.isIFrameAlreadyExist(id) && await api.showIFrame(id))
		return true;
	const viewport = eda.sys_Window.getViewportSize();
	const width = Math.min(780, viewport.width - 24);
	const height = Math.min(540, viewport.height - 100);
	return openPanel(`/dist/log-${slot}.html`, width, height, id, {
		title: `${ref} · 固件日志`,
		grayscaleMask: false,
		maximizeButton: true,
		minimizeButton: true,
		minimizeStyle: 'collapsed',
		x: Math.max(0, Math.min(24 + slot * 20, viewport.width - width)),
		y: Math.max(0, Math.min(98 + slot * 22, viewport.height - height - 45)),
	});
}

export const windowId = (slot: number) => slot ? panelId + slot : panelId;
export async function resizeMonitor(slot: number, wide: boolean, width: number, height: number) {
	if (!Number.isFinite(width) || !Number.isFinite(height))
		return;
	const viewport = eda.sys_Window.getViewportSize();
	return eda.sys_IFrame.modifyIFrame(windowId(slot), {
		width: Math.min(viewport.width - 24, Math.max(wide ? 565 : 292, Math.round(width))),
		height: Math.min(viewport.height - 80, Math.max(wide ? 370 : 315, Math.round(height))),
	});
}

export async function openMonitor(slot: number, title: string, wide = false, serial?: 'mqtt' | 'com', instrument?: 'scope' | 'analyzer' | 'meter') {
	const id = windowId(slot);
	const frame = eda.sys_IFrame;
	if (await frame.isIFrameAlreadyExist(id) && await frame.showIFrame(id))
		return true;
	const viewport = eda.sys_Window.getViewportSize();
	const meter = instrument === 'meter';
	const width = Math.max(220, Math.min(wide ? 900 : meter ? 360 : serial ? 460 : 350, viewport.width - 48));
	const height = Math.max(235, Math.min(wide ? 552 : meter ? 430 : serial ? 630 : 495, viewport.height - 148));
	const path = meter ? '/iframe/meter.html' : wide ? `/dist/${instrument}-${slot}.html`
		: serial ? `/dist/${serial}-${slot}.html` : slot ? `/dist/panel-${slot}.html` : '/iframe/firmware.html';
	return openPanel(path, width, height, id, {
		title,
		grayscaleMask: false,
		maximizeButton: true,
		minimizeButton: true,
		minimizeStyle: 'collapsed',
		x: wide ? Math.round((viewport.width - width) / 2) + (slot % 3 - 1) * Math.min(40, (viewport.width - width) / 2) : Math.max(0, viewport.width - (1 + slot % 3) * (width + 10) - 20),
		y: Math.max(0, Math.min(99 + 24 * Math.floor(slot / 3), viewport.height - height - 45)),
	});
}
