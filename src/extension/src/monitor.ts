export { readings } from './readings.ts';

export const panelId = 'espCosimFirmware';
export const telemetry = 'esp-cosim-telemetry-v51';
export const clockId = 'espCosimClock';

export async function openClock() {
	const frame = eda.sys_IFrame;
	if (await frame.isIFrameAlreadyExist(clockId) && await frame.showIFrame(clockId))
		return true;
	const viewport = eda.sys_Window.getViewportSize();
	const width = Math.min(340, viewport.width - 24);
	return frame.openIFrame('/iframe/clock.html', width, 52, clockId, {
		title: '嵌入式联算',
		grayscaleMask: false,
		minimizeButton: true,
		minimizeStyle: 'collapsed',
		x: Math.max(0, Math.round((viewport.width - width) / 2)),
		y: 92,
	});
}

export const logId = (slot: number) => `espCosimLog${slot}`;

export async function openLog(slot: number, ref: string) {
	const id = logId(slot);
	const api = eda.sys_IFrame;
	if (await api.isIFrameAlreadyExist(id) && await api.showIFrame(id))
		return true;
	const viewport = eda.sys_Window.getViewportSize();
	const width = Math.min(780, viewport.width - 24);
	const height = Math.min(540, viewport.height - 100);
	return api.openIFrame(`/dist/log-${slot}.html`, width, height, id, {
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
	return frame.openIFrame(meter ? '/iframe/meter.html' : wide ? `/dist/${instrument}-${slot}.html` : serial ? `/dist/${serial}-${slot}.html` : slot ? `/dist/panel-${slot}.html` : '/iframe/firmware.html', width, height, id, {
		title,
		grayscaleMask: false,
		maximizeButton: true,
		minimizeButton: true,
		minimizeStyle: 'collapsed',
		x: wide ? Math.round((viewport.width - width) / 2) + (slot % 3 - 1) * Math.min(40, (viewport.width - width) / 2) : Math.max(0, viewport.width - (1 + slot % 3) * (width + 10) - 20),
		y: Math.max(0, Math.min(99 + 24 * Math.floor(slot / 3), viewport.height - height - 45)),
	});
}
