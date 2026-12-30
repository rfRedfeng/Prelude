import type { DisplayFrame } from '../../core/contracts/index.ts';

// One integrated simulation owns the engine until STOP. This is a passive
// view of its display snapshots, independent of the inspector's selected part.
const id = 'espCosimDisplays';
const topic = 'esp-cosim-displays-v1';
const ready = 'esp-cosim-displays-ready-v1';

export class DisplayWindow {
	private subscription?: ISYS_MessageBusTask;
	private latest?: DisplayFrame[];
	private opened = false;
	closed = false;

	private publish() {
		if (!this.closed && this.latest)
			eda.sys_MessageBus.publish(topic, { frames: this.latest });
	}

	private detach() {
		this.closed = true;
		this.latest = undefined;
		this.subscription?.cancel();
		this.subscription = undefined;
	}

	async update(frames: DisplayFrame[]) {
		if (this.closed || !frames.length) return;
		this.latest = frames;
		if (!this.opened) {
			const viewport = eda.sys_Window.getViewportSize();
			const width = Math.min(272, viewport.width - 16);
			const height = Math.min(viewport.height - 106, frames.reduce((sum, d) => sum + (d.kind === 'lcd' ? 78 : 158), 0));
			// Subscribe before opening. The iframe can load either side of the
			// first publish, including after a static frame has stopped changing.
			this.subscription = eda.sys_MessageBus.subscribe(ready, () => this.publish());
			try {
				this.opened = await eda.sys_IFrame.openIFrame('/iframe/displays.html', width, height, id, {
					title: '仿真显示屏',
					grayscaleMask: false,
					minimizeButton: true,
					minimizeStyle: 'collapsed',
					x: Math.max(0, viewport.width - width - 12),
					y: Math.max(0, Math.min(98, viewport.height - height - 50)),
					buttonCallbackFn: (button) => {
						if (button === 'close') {
							this.opened = false;
							this.detach();
						}
					},
				});
				if (!this.opened) throw new Error('无法打开仿真显示屏');
			}
			catch (error) {
				this.detach();
				throw error;
			}
		}
		this.publish();
	}

	async close() {
		this.detach();
		if (!this.opened) return;
		this.opened = false;
		if (!await eda.sys_IFrame.closeIFrame(id))
			throw new Error('无法关闭仿真显示屏');
	}
}
