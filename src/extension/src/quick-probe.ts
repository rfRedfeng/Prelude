import type { Simulation } from './session.ts';
import type { Bubble } from './probe-markers.ts';
import { probeByKey, probePoint, references, type ProbePoint } from './probe-point.ts';

const frameId = 'prelude-quick-probe';
const request = 'prelude-probe-request-v1';
const response = 'prelude-probe-state-v1';
export type Context = {
	sim?: Simulation;
	runId?: string;
	state: string;
	active: () => Promise<boolean>;
	valid: () => boolean;
};

export class QuickProbe {
	private read: () => Context;
	private subscription?: { cancel(): void };
	private timer?: ReturnType<typeof setTimeout>;
	private heartbeat = 0;
	private epoch = '';
	private seq = 0;
	private revision = 0;
	private runId?: string;
	private key?: string;
	private candidate?: string;
	private pinned = false;
	private busy = false;
	private anchor?: { x: number; y: number };
	private reference = 'GND';
	private nets: string[] = [];
	private paint?: (bubble?: Bubble) => void;

	constructor(read: () => Context, paint?: (bubble?: Bubble) => void) {
		this.paint = paint;
		this.read = read;
	}

	async open() {
		const frames = eda.sys_IFrame;
		if (this.subscription && await frames.isIFrameAlreadyExist(frameId) && await frames.showIFrame(frameId)) return;
		this.detach();
		const epoch = this.epoch = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
		this.subscription = eda.sys_MessageBus.subscribe(request, msg => {
			if (epoch !== this.epoch || !msg) return;
			if (msg.op === 'ready') this.heartbeat = Date.now();
			else if (msg.op === 'reference' && msg.epoch === epoch && this.runId && msg.runId === this.runId
				&& this.nets.includes(msg.reference)) {
				this.reference = msg.reference;
				this.revision++;
			}
			else if (msg.op === 'pin' && msg.epoch === epoch && this.runId && msg.runId === this.runId
				&& msg.key === this.key && this.key && typeof msg.pinned === 'boolean') {
				this.pinned = msg.pinned;
				this.candidate = undefined;
				this.revision++;
			}
			else return;
			if (!this.busy && !this.timer) void this.poll();
		});
		try {
			const opened = await frames.openIFrame('/iframe/quick-probe.html', 330, 202, frameId, {
				title: 'Prelude · 快速测量', x: 12, y: 150, grayscaleMask: false,
				minimizeButton: true, minimizeStyle: 'collapsed',
				buttonCallbackFn: button => { if (button === 'close' && this.epoch === epoch) this.detach(); },
			});
			if (!opened) throw Error('快速测量窗口未打开，请重新加载 Prelude');
		}
		catch (err) {
			this.detach();
			throw err;
		}
	}

	private clear() {
		this.key = this.runId = this.candidate = this.anchor = undefined;
		this.reference = 'GND';
		this.nets = [];
		this.paint?.();
		this.pinned = false;
	}

	reset() {
		this.revision++;
		this.clear();
		if (this.subscription) this.send('idle');
	}

	private send(state: string, us = 0, point?: ProbePoint, tip?: string) {
		eda.sys_MessageBus.publish(response, {
			epoch: this.epoch, seq: ++this.seq, state, runId: this.runId ?? '', us, point, tip, pinned: this.pinned, reference: this.reference, nets: this.nets,
		});
	}

	// The probe never advances the simulation or queues work on the controller.
	// Reject a delayed host response after an edit, page switch, stop or re-pin.
	private async poll() {
		if (!this.subscription || this.busy) return;
		if (Date.now() - this.heartbeat > 3600) { this.clear(); return; }
		this.busy = true;
		const token = this.revision;
		let watchdog: ReturnType<typeof setTimeout> | undefined;
		try {
			const view = this.read();
			const { sim, runId } = view;
			if (!view.valid() || !sim || !runId || !sim.sampleCount) {
				this.clear();
				this.send(view.valid() ? 'idle' : 'inactive');
				return;
			}
			if (runId !== this.runId) this.clear();
			const cursor = async () => {
				if (!await view.active() || token !== this.revision || !view.valid()) return;
				if (this.pinned) return { pos: undefined };
				const pos = await eda.sch_SelectControl.getCurrentMousePosition();
				if (token === this.revision && view.valid() && await view.active()) return { pos };
			};
			const hit = await Promise.race([cursor(), new Promise<never>((_, reject) => {
				watchdog = setTimeout(() => reject(Error('timeout')), 2200);
			})]);
			if (token !== this.revision) return;
			if (!hit || !view.valid()) {
				this.clear();
				this.send('inactive');
				return;
			}
			if (!this.nets.length) this.nets = references(sim.board);
			this.runId = runId;
			const pos = hit.pos;
			const target = pos && probePoint(sim, pos.x, pos.y, this.reference);
			// Keep the last target reachable while crossing empty canvas to the pin button.
			if (target && (!this.key || this.candidate === target.key)) this.key = target.key;
			this.candidate = target?.key;
			const point = this.key ? (target?.key === this.key ? target : probeByKey(sim, this.key, this.reference)) : undefined;
			if (!point) this.pinned = false;
			const previous = !this.pinned && point && point.key !== target?.key;
			if (target && pos && !previous) this.anchor = { x: pos.x, y: pos.y };
			this.paint?.(point && this.anchor && !previous ? {
				...this.anchor, v: point.v, ma: point.ma, vertical: point.vertical, reference: this.reference, pinned: this.pinned,
			} : undefined);
			this.send(this.read().state, sim.cpu.cycles() / sim.cpu.cycles_per_us(), point,
				previous ? '上次测点 · 请悬停在导线中段' : undefined);
		}
		catch {
			if (token === this.revision) {
				this.clear();
				this.send('inactive', 0, undefined, '暂时无法读取测点，请回到当前原理图');
			}
		}
		finally {
			clearTimeout(watchdog);
			this.busy = false;
			if (this.epoch) {
				this.timer = setTimeout(() => { this.timer = undefined; void this.poll(); }, 150);
			}
		}
	}

	private detach() {
		this.revision++;
		this.epoch = '';
		this.heartbeat = 0;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.subscription?.cancel();
		this.subscription = undefined;
		this.clear();
	}

	async close() {
		this.detach();
		if (await eda.sys_IFrame.isIFrameAlreadyExist(frameId)) await eda.sys_IFrame.closeIFrame(frameId);
	}
}
