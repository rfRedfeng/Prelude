import type { DisplayFrame } from '../../core/contracts/index.ts';

// Each packaged iframe has its own slot and bus topics. A slot is assigned
// once per device UID, so two identical modules can be moved or closed apart.
interface Screen {
	id: string;
	slot: number;
	opened: boolean;
	closed: boolean;
	subscription?: ISYS_MessageBusTask;
	latest?: DisplayFrame;
	key?: string;
}

function detach(screen: Screen) {
	screen.subscription?.cancel();
	screen.subscription = undefined;
	screen.latest = undefined;
	screen.key = undefined;
}

function publish(screen: Screen) {
	if (screen.latest)
		eda.sys_MessageBus.publish(`esp-cosim-display-v2-${screen.slot}`, screen.latest);
}

export class DisplayWindow {
	private screens = new Map<string, Screen>();
	private column = 0;
	private top = 98;

	// The assembled circuit and its set of displays are fixed until STOP.
	get closed() {
		return this.screens.size > 0 && [...this.screens.values()].every(s => s.closed);
	}

	private async open(screen: Screen, frame: DisplayFrame) {
		// Match the 16 prebuilt inspector slots in config/runtime.ts.
		if (screen.slot >= 16) throw new Error('超过显示窗口数量');
		const viewport = eda.sys_Window.getViewportSize();
		const width = Math.min(272, viewport.width - 16);
		const height = Math.min(viewport.height - 106, frame.kind === 'lcd' ? 78 : 158);
		// Leave room for the native title bar and a gap between windows.
		const outer = height + 44;
		if (this.top > 98 && this.top + outer > viewport.height) {
			this.column++;
			this.top = 98;
		}
		const x = Math.max(0, viewport.width - width - 12 - this.column * (width + 12));
		const y = Math.max(0, Math.min(this.top, viewport.height - outer));
		const { slot, id } = screen;
		// The iframe can ask for its static first frame before or after open()
		// resolves. Cache it and subscribe before starting the host request.
		screen.subscription = eda.sys_MessageBus.subscribe(`esp-cosim-display-ready-v2-${slot}`, () => publish(screen));
		const path = slot ? `/dist/display-${slot}.html` : '/iframe/displays.html';
		const opened = await eda.sys_IFrame.openIFrame(path, width, height, id, {
			title: `${frame.ref} · ${frame.kind.toUpperCase()}`,
			grayscaleMask: false,
			minimizeButton: true,
			minimizeStyle: 'collapsed',
			x,
			y,
			buttonCallbackFn: (button) => {
				if (button === 'close') {
					screen.opened = false;
					screen.closed = true;
					detach(screen);
				}
			},
		});
		if (!opened) throw new Error('无法打开仿真显示屏');
		if (!screen.closed) {
			screen.opened = true;
			this.top = y + outer;
		}
	}

	async update(frames: DisplayFrame[], warn: (text: string) => void) {
		for (const frame of frames) {
			let screen = this.screens.get(frame.uid);
			if (!screen) {
				const slot = this.screens.size;
				screen = { slot, id: `espCosimDisplay${slot}`, opened: false, closed: false };
				this.screens.set(frame.uid, screen);
			}
			// Keep the closed entry for the rest of this run. A later frame
			// must not resurrect the window or be sent to another screen.
			if (screen.closed) continue;
			const key = JSON.stringify([frame.on, frame.backlight, !!frame.writes, frame.pixels]);
			if (screen.key === key) continue;
			screen.key = key;
			screen.latest = frame;
			try {
				if (!screen.opened) await this.open(screen, frame);
				publish(screen);
			}
			catch {
				screen.closed = true;
				detach(screen);
				warn(`${frame.ref} 显示窗口不可用，可双击器件查看画面`);
			}
		}
	}

	async close() {
		let failed = false;
		for (const screen of this.screens.values()) {
			detach(screen);
			if (!screen.opened) continue;
			screen.opened = false;
			try {
				if (!await eda.sys_IFrame.closeIFrame(screen.id)) failed = true;
			}
			catch { failed = true; }
		}
		this.screens.clear();
		if (failed) throw new Error('无法关闭仿真显示屏');
	}
}
