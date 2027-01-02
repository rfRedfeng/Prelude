import { circuitLaws, equivalentResistance, type LawData } from './circuit-laws.ts';
import { lawMarkers, type Focus, type LawLayer } from './law-markers.ts';
import { thevenin, theveninLoads } from './thevenin.ts';
import type { Context } from './quick-probe.ts';

const titles = { laws: '电路定律与等效', voltage: '电压分布', current: '电流分布', power: '功率分布' };
export type CircuitView = keyof typeof titles;
type Row = { title: string; route: string; value: number | null; detail: string };
const fmt = (v: number | null, unit: string) => v === null ? '—' : Number(v.toPrecision(5)) + ' ' + unit;
const byMagnitude = (a: Row, b: Row) => (b.value === null ? -1 : Math.abs(b.value)) - (a.value === null ? -1 : Math.abs(a.value));

export function distribution(data: LawData, view: Exclude<CircuitView, 'laws'>): Row[] {
	if (view === 'voltage') return data.kcl.map(n => ({
		title: n.net, route: '相对 GND', value: n.v,
		detail: n.missing.length ? '有未测支路' : n.terms.length + ' 个支路端点',
	})).sort(byMagnitude);
	return data.branches.map(({ ref, from, to, ma, v }) => {
		const mw = v !== null && ma !== null ? v * ma : NaN;
		return {
			title: ref, route: from + ' → ' + to,
			value: view === 'current' ? ma : Number.isFinite(mw) ? mw : null,
			detail: view === 'current' ? '压降 ' + fmt(v, 'V') : fmt(v, 'V') + ' × ' + fmt(ma, 'mA'),
		};
	}).sort(byMagnitude);
}

const id = (key: CircuitView) => 'prelude-' + key + '-v1';
const channel = (key: CircuitView, phase: string) => 'prelude-' + key + '-' + phase + '-v1';

// Windows request snapshots independently. Coalesce simultaneous requests so
// all open views share the same solver sample, without creating an acquisition.
export class CircuitAnalysis {
	private read: () => Context;
	private subscriptions = new Map<CircuitView, {cancel(): void}>();
	private pending = new Set<CircuitView>();
	private focus?: Focus & { runId:string };
	private paint?: (layer?:LawLayer) => void;
	private expiry?: ReturnType<typeof setTimeout>;
	private ports?: {from: string; to: string; runId: string};
	private timer?: ReturnType<typeof setTimeout>;
	private revision = 0;
	private busy = false;

	constructor(read: () => Context, paint?: (layer?:LawLayer) => void) {
		this.read = read;
		this.paint = paint;
	}

	private clearLayer() {
		clearTimeout(this.expiry);
		this.focus = undefined;
		this.paint?.();
	}

	// Discard a stuck or hidden iframe's overlay even if the host never
	// delivers its close callback. The next live poll reselects the target.
	private keepAlive() {
		clearTimeout(this.expiry);
		if (this.focus?.enabled) this.expiry = setTimeout(() => this.clearLayer(), 3800);
	}

	async open(key: CircuitView) {
		const frames = eda.sys_IFrame;
		if (this.subscriptions.has(key) && await frames.isIFrameAlreadyExist(id(key)) && await frames.showIFrame(id(key))) return;
		this.detach(key);
		const sub = eda.sys_MessageBus.subscribe(channel(key, 'request'), msg => {
			if (!msg || this.subscriptions.get(key) !== sub) return;
			if (key === 'laws' && msg.op === 'layer') {
				const { mode, target, enabled, runId } = msg;
				if (!runId || runId !== this.read().runId || typeof target !== 'string' || typeof enabled !== 'boolean') return;
				if (mode === 'off') this.clearLayer();
				else if (mode === 'kcl' || mode === 'thevenin' || (mode === 'kvl' && /^(0|[1-9]\d{0,2})$/.test(target))) {
					this.focus = { mode, target, enabled, runId };
					if (!enabled) this.paint?.();
					this.ports = undefined;
				}
				else return;
			}
			else if (key === 'laws' && msg.op === 'equivalent' && msg.runId && msg.runId === this.read().runId
				&& typeof msg.from === 'string' && typeof msg.to === 'string') {
				this.clearLayer();
				this.ports = { from: msg.from, to: msg.to, runId: msg.runId };
			}
			else if (msg.op !== 'ready') return;
			if (key === 'laws') this.keepAlive();
			this.pending.add(key);
			this.schedule();
		});
		this.subscriptions.set(key, sub);
		const {width, height} = eda.sys_Window.getViewportSize();
		const laws = key === 'laws';
		const w = Math.min(laws ? 450 : 354, Math.max(265, width - 36));
		const h = Math.min(laws ? 530 : 414, Math.max(210, height - 115));
		const x = { voltage: 12, current: (width - w) / 2, power: width - w - 12, laws: 12 }[key];
		try {
			const file = laws ? '/iframe/circuit-laws.html' : '/dist/view-' + key + '.html';
			const ok = await frames.openIFrame(file, w, h, id(key), {
				title: 'Prelude · ' + titles[key], x: Math.max(0, Math.floor(x)), y: Math.min(laws ? 99 : 175, Math.max(10, height - h - 85)),
				grayscaleMask: false, maximizeButton: true, minimizeButton: true, minimizeStyle: 'collapsed',
				buttonCallbackFn: button => { if (button === 'close' && this.subscriptions.get(key) === sub) this.detach(key); },
			});
			if (!ok) throw Error(titles[key] + '窗口未打开，请检查安装包');
		}
		catch (err) { this.detach(key); throw err; }
	}

	private schedule() {
		if (this.timer || this.busy || !this.pending.size) return;
		this.timer = setTimeout(() => { this.timer = undefined; void this.refresh(); }, 40);
	}

	private async refresh() {
		this.busy = true;
		const revision = this.revision;
		const keys = [...this.pending];
		this.pending.clear();
		const ctx = this.read();
		const {sim, runId} = ctx;
		let watchdog: ReturnType<typeof setTimeout> | undefined;
		const send = (key: CircuitView, msg: object) => {
			if (revision === this.revision && this.subscriptions.has(key)) eda.sys_MessageBus.publish(channel(key, 'state'), msg);
		};
		try {
			const active = await Promise.race([ctx.active(), new Promise<boolean>(resolve => {
				watchdog = setTimeout(() => resolve(false), 2300);
			})]);
			if (revision !== this.revision) return;
			if (!active || !ctx.valid() || !sim?.sampleCount || !runId) {
				this.ports = undefined;
				this.clearLayer();
				for (const key of keys) send(key, {state: active && ctx.valid() ? 'idle' : 'inactive', runId: '', us: 0});
				return;
			}
			const snapshot = { state: this.read().state, runId, us: sim.cpu.cycles() / sim.cpu.cycles_per_us() };
			const data = circuitLaws(sim, keys.includes('laws'));
			for (const key of keys) {
				if (key !== 'laws') send(key, {...snapshot, rows: distribution(data, key)});
				else {
					const ports = this.ports;
					const equivalent = ports?.runId === runId && data.nets.includes(ports.from) && data.nets.includes(ports.to)
						? {...ports, ...equivalentResistance(sim, ports.from, ports.to)} : undefined;
					const loads = theveninLoads(sim);
					const focus = this.focus?.runId === runId ? this.focus : undefined;
					const port = focus?.mode === 'thevenin' && loads.some(p => p.uid === focus.target)
						? { uid: focus.target, ...thevenin(sim, focus.target) } : undefined;
					let note = '';
					let layer: LawLayer | undefined;
					if (focus?.enabled) {
						try { ({ layer, note } = lawMarkers(sim.board, data, focus, port)); }
						catch { note = '原图导线无法定位，仍可核对支路读数。'; }
					}
					this.paint?.(layer);
					send(key, {...snapshot, data: {...data, equivalent, loads, thevenin: port,
						layer: focus ? {...focus, note} : null }});
				}
			}
		}
		catch {
			if (revision !== this.revision) return;
			if (keys.includes('laws')) this.clearLayer();
			for (const key of keys) send(key, {state: 'inactive', tip: '暂时无法读取支路，请检查图纸与当前运行'});
		}
		finally { clearTimeout(watchdog); this.busy = false; this.schedule(); }
	}

	reset() {
		this.revision++;
		this.ports = undefined;
		this.clearLayer();
		this.pending.clear();
		for (const key of this.subscriptions.keys()) eda.sys_MessageBus.publish(channel(key, 'state'), { state: 'idle', runId: '', us: 0 });
	}

	private detach(key: CircuitView) {
		this.pending.delete(key);
		this.subscriptions.get(key)?.cancel();
		this.subscriptions.delete(key);
		if (key === 'laws') {
			this.ports = undefined;
			this.clearLayer();
		}
		this.revision++;
	}

	async close() {
		clearTimeout(this.timer);
		this.timer = undefined;
		await Promise.allSettled([...this.subscriptions.keys()].map(async key => {
			this.detach(key);
			if (await eda.sys_IFrame.isIFrameAlreadyExist(id(key))) await eda.sys_IFrame.closeIFrame(id(key));
		}));
	}
}
