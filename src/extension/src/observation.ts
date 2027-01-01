import type { InstrumentBinding } from './analyzer-device.ts';
import type { Board } from './board.ts';
import type { Run } from './report.ts';
import type { Simulation } from './session.ts';
import { busAdapter, definition, sensorAdapter } from './registry.ts';
import { capture, describeConnections, exportLog } from './report.ts';
import { Recorder } from './signals/recorder.ts';

// Same evidence for a hand-written image and a demo. Never parse the UART
// as a measurement, infer test intent or synthesize responses from an input.
export class Observation {
	lines: string[] = [];
	devices: { uid: string; ref: string; model: string; category: string; reason: string; route: string[] }[] = [];
	selected = '';
	selection = 0;
	connections?: ReturnType<typeof describeConnections>;
	run?: Run;
	private records = new Map<string, { wiring: string; recorder: Recorder }>();

	recorderFor(device: InstrumentBinding) {
		const wiring = JSON.stringify(device.clips);
		const record = this.records.get(device.uid);
		if (record?.wiring === wiring)
			return record.recorder;
		const recorder = new Recorder();
		this.records.set(device.uid, { wiring, recorder });
		return recorder;
	}

	syncInstruments(devices: InstrumentBinding[]) {
		for (const uid of this.records.keys()) {
			if (!devices.some(device => device.uid === uid))
				this.records.delete(uid);
		}
		for (const device of devices)
			this.recorderFor(device);
	}

	stopRecorders() {
		for (const { recorder } of this.records.values())
			recorder.stop();
	}

	private stopped?: ReturnType<typeof capture>;
	private stoppedChips = new Map<string, { file: string; data: ReturnType<typeof capture> }>();
	previous?: { file: string; uart: string; firmwareLog: ReturnType<Simulation['console']['snapshot']>; bus: string[]; reads: number };
	private routes = new Map<string, string>();
	private lastTransaction = 0;
	private layout = '';
	private watched = new Set<number>();

	record(message: string) {
		this.lines.unshift(`${new Date().toTimeString().slice(0, 8)}  ${message}`);
		this.lines.length = Math.min(100, this.lines.length);
	}

	bind(source: Board, target: Board, direct = false) {
		const identity = JSON.stringify(source.controllers.map(({ part }) => [part.uid, part.profile, part.physical]));
		const samePage = direct && this.layout === identity;
		if (this.layout !== identity) {
			this.run = this.previous = this.stopped = undefined;
			this.stoppedChips.clear();
			this.watched.clear();
			this.records.clear();
			this.layout = identity;
		}
		this.selected = '';
		// Opening another panel on the same page must not discard a capture.
		// Recorder.begin starts a fresh segment at the next simulation start.
		if (!samePage)
			this.records.clear();
		this.connections = describeConnections(source, target);
		const buses = this.connections.buses;
		const routes = new Map<string, string>();
		this.devices = target.parts.map((part) => {
			const def = definition(part.profile);
			const reason = part.physical ? '已确认引脚映射' : [part.props['Supplier Part'], part.props['Manufacturer Part']].filter(Boolean).join(' · ') || '位号与阻值推断';
			const route: string[] = [];
			const bus = buses.find(b => b.uid === part.uid);
			if (bus) {
				const original = source.parts.find(p => p.uid === part.uid)!;
				const adapter = busAdapter(part.profile);
				for (const role of adapter.lines) {
					const pin = def.pins.find(p => p.role === role)!.number;
					const key = `${part.uid}/${role}`;
					const from = `${part.ref}.${part.physical?.[pin] ?? pin} ${role}`;
					const to = bus.lines.filter(line => line.role === role)
						.map(line => `${line.mcuRef}.${line.mcuPad} ${line.terminal}`)
						.join('、') || '未发现相连主控';
					const net = original.nets[Number(pin)];
					route.push(`${from} ↔ ${to}`);
					const old = this.routes.get(key);
					this.record(`${from} · ${direct ? '本页接线' : `原图网络 ${net}`} ${old && old !== to ? `${old} → ` : ''}${to}`);
					routes.set(key, to);
				}
				route.push(bus.address === undefined ? adapter.protocol : `${adapter.protocol} · 0x${bus.address.toString(16)}`);
			}
			this.record(`${part.ref} · ${reason} → ${def.id} · ${part.pins.length} 脚`);
			return { uid: part.uid, ref: part.ref, model: ['display', 'storage', 'inlet', 'rail', 'eload', 'highside', 'regulator'].includes(def.category) ? def.match.mpn : part.model, category: def.category, reason, route };
		});
		this.routes = routes;
		for (const omitted of source.omitted ?? [])
			this.record(`${omitted.ref} · 仅保留图形，各引脚按开路处理`);
		this.record(`${direct ? '已读取本页接线' : '已核对原理图'} · ${target.parts.length} 个器件 · ${target.wires.length} 组导线`);
	}

	select(uid: string) {
		const part = this.devices.find(d => d.uid === uid);
		if (!part)
			return;
		this.selected = uid;
		this.selection++;
		this.record(`选中 ${part.ref} · ${part.model}`);
	}

	start(file: string, probes: number[], analog = false) {
		this.watched = new Set(probes);
		this.run = { startedAt: new Date().toISOString(), file, connections: this.connections! };
		this.stopped = undefined;
		this.stoppedChips.clear();
		this.previous = undefined;
		this.lastTransaction = 0;
		this.record(analog ? '启动电路瞬态仿真' : `启动固件 · ${file}`);
	}

	sample(sim: Simulation) {
		const sensor = sim.sensor;
		if (sensor && sensor.transactions && !this.lastTransaction) {
			const part = sim.board.sensors[0];
			this.record(`首次 ${sensorAdapter(part.profile).protocol} 事务 · ${part.ref} · 详见导出记录`);
			this.lastTransaction = sensor.transactions;
		}
	}

	finish(sim: Simulation, file: string) {
		this.stopRecorders();
		const count = sim.sensor?.transactions;
		sim.console.flush();
		if (sim.board.analog) return this.record('电路仿真已停止');
		this.stopped = capture(sim);
		if (sim.board.controllers.length > 1) {
			for (const { part } of sim.board.controllers) {
				sim.processors?.find(c => c.binding.part.uid === part.uid)?.console.flush();
				this.stoppedChips.set(part.uid, { file: sim.files.get(part.uid)!, data: capture(sim, part.uid) });
			}
		}
		this.previous = { file, firmwareLog: sim.console.snapshot(), uart: sim.uart, bus: sim.sensor?.bus.slice() ?? [], reads: sim.sensor?.reads ?? 0 };
		this.record(`固件停止 · ${file}${count === undefined ? '' : ` · ${count} 次事务 · ${this.previous.reads} 次数据读取`}`);
	}

	previousFor(uid: string) {
		const last = this.stoppedChips.get(uid);
		return last && { file: last.file, firmwareLog: last.data.firmwareLog, uart: last.data.uart };
	}

	report(sim: Simulation | undefined, startedAt: string, format: 'txt' | 'jsonl', uid?: string, raw = false) {
		const run = this.run;
		if (!run || run.startedAt !== startedAt)
			return;
		if (uid && ((sim && sim.board.controllers.length > 1) || this.stoppedChips.size)) {
			const part = this.devices.find(d => d.uid === uid && d.category === 'mcu');
			const file = sim ? sim.files.get(uid) : this.stoppedChips.get(uid)?.file;
			const data = sim ? capture(sim, uid) : this.stoppedChips.get(uid)?.data;
			if (part && data && file)
				return exportLog({ ...run, file, controller: { uid, ref: part.ref } }, data, !sim, format, raw);
			return;
		}
		const data = sim ? capture(sim) : this.stopped;
		if (data)
			return exportLog(run, data, !sim, format, raw);
	}

	private scope(sim?: Simulation) {
		const edges = (sim?.sensor?.edges ?? this.stopped?.edges ?? []).filter(edge => this.watched.has(edge.pin));
		// Only a sensor currently owns a dedicated edge capture. A display
		// must neither suppress GPIO samples nor disable that sensor capture.
		const buses = this.run?.connections.buses.filter(b => definition(b.model).category === 'sensor');
		const bus = buses?.length === 1 ? buses[0] : undefined;
		const paired = bus?.lines.every(pin => this.watched.has(pin.io));
		const frames = paired ? sim?.sensor?.frames ?? this.stopped?.frames ?? [] : [];
		const sampled = [];
		for (const pin of this.watched) {
			if (bus?.protocol === 'i2c' && bus.lines.some(line => line.io === pin))
				continue;
			for (const sample of sim?.samples ?? this.stopped?.samples ?? []) {
				const v = sample.pins[pin]?.volts;
				if (v != null)
					sampled.push({ pin, level: v >= 0.7 * sample.vdd, ns: String(Math.round(sample.simUs * 1000)) });
			}
		}
		const solver = sim ? !!sim.engine : this.stopped?.coupled;
		const waveform = solver && this.watched.size
			? (sim?.samples ?? this.stopped?.samples ?? []).map(s => ({
					us: s.simUs,
					v: Object.fromEntries([...this.watched].map(io => [io, s.pins[io]?.volts ?? null])),
				}))
			: [];
		return { waveform, edges: edges.concat(sampled), frames, sampled: sampled.length };
	}

	snapshot(sim?: Simulation, skipScope = false, compact = false) {
		return {
			devices: this.devices,
			connections: this.connections,
			busConnections: this.run?.connections.buses ?? this.connections?.buses ?? [],
			scope: skipScope ? {} : this.scope(sim),
			startedAt: this.run?.startedAt,
			selected: this.selected,
			selection: this.selection,
			log: compact ? undefined : this.lines,
			firmwareLog: compact ? undefined : sim?.console.snapshot(),
			bus: sim?.sensor?.bus ?? [],
			previous: sim || compact ? undefined : this.previous,
		};
	}
}
