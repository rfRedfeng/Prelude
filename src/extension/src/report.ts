import type { Board } from './board.ts';
import type { Simulation } from './session.ts';
import { solve } from './circuit.ts';
import { targets } from './firmware.ts';
import { busAdapter, definition } from './registry.ts';
import { c3Module, s3Adapter } from './signals/esp-profiles.ts';

export function logFormat(profile: string) {
	return profile === c3Module.id || profile === s3Adapter.id ? 'esp_log' : 'uart';
}

// Keep schematic evidence independent of observed firmware traffic.
export function describeConnections(source: Board, target: Board) {
	const { wirings } = solve(target, new Set(), 0, 0);
	const mcu = source.mcu;
	const pins = source.controllers.flatMap(({ part: mcu, gpio }) => {
		const controller = target.controllers.find(c => c.part.uid === mcu.uid);
		if (!controller)
			throw new Error(`${mcu.ref} 缺少原理图实例`);
		const { terminals } = targets.get(mcu.profile);
		return definition(mcu.profile).pins.filter(p => terminals.has(p.role) && (!mcu.physical || mcu.physical[p.number])).map((pad) => {
			const io = terminals.get(pad.role)!;
			const net = gpio.get(io);
			const wire = controller.gpio.get(io);
			const peers = wire
				? target.parts.flatMap(p =>
						definition(p.profile).pins.filter(q => (p.uid !== mcu.uid || q.number !== pad.number) && p.nets[Number(q.number)] === wire).map(q => ({
							ref: p.ref,
							pad: p.physical?.[q.number] ?? q.number,
							role: q.role,
						})))
				: [];
			return { io, terminal: pad.role, uid: mcu.uid, ref: mcu.ref, pad: mcu.physical?.[pad.number] ?? pad.number, net: net ?? null, wire: wire ?? null, peers };
		});
	});
	const buses = [...target.sensors, ...target.parts.filter(p => p.model === 'display' || p.model === 'storage')].map((p) => {
		const profile = definition(p.profile);
		const wiring = wirings.get(p.uid);
		if (!wiring && profile.bus.kind === 'i2c')
			throw new Error('未核验 I²C 接线');
		const lines = busAdapter(p.profile).lines.flatMap((role) => {
			const pad = profile.pins.find(pin => pin.role === role)!.number;
			const net = p.nets[Number(pad)];
			const i2cRole = role === 'SDA' || role === 'SCL' ? role : undefined;
			const endpoints = wiring && i2cRole
				? wiring.endpoints?.[i2cRole] ?? [{ uid: mcu.uid, io: wiring.pins[i2cRole] }]
				: pins.filter(pin => pin.wire === net);
			return endpoints.map(({ io, uid }) => {
				const mcuPin = pins.find(pin => pin.io === io && pin.uid === uid);
				if (!mcuPin)
					throw new Error(`${p.ref} 的 ${role} 无法回查主控引脚`);
				return { role, pad: p.physical?.[pad] ?? pad, io, terminal: mcuPin.terminal, mcuRef: mcuPin.ref, mcuUid: uid, mcuPad: mcuPin.pad };
			});
		});
		return { ref: p.ref, uid: p.uid, model: profile.id, protocol: profile.bus.kind, address: wiring?.addr, lines };
	});
	return { mcu: source.analog ? undefined : mcu.profile, pins, buses, openCircuit: source.omitted?.map(p => p.ref) };
}

export function capture(sim: Simulation, uid = sim.board.mcu.uid) {
	const core = sim.processors?.find(p => p.binding.part.uid === uid);
	const part = core?.binding.part ?? sim.board.mcu;
	if (part.uid !== uid)
		throw new Error('找不到要导出的主控实例');
	const cpu = core?.cpu ?? sim.cpu;
	const log = core?.console ?? sim.console;
	const inputs = sim.board.sensors.map(({ ref, uid }) => ({ ref, uid, env: sim.sensorFor(uid)?.environment }));
	return {
		profile: part.profile,
		target: targets.get(part.profile).id,
		ticksPerUs: cpu.cycles_per_us(),
		logFormat: logFormat(part.profile),
		coupled: !!sim.engine,
		wire: !!sim.engine && 'runInterval' in sim.engine,
		hasSensor: inputs.length > 0,
		simUs: cpu.cycles() / cpu.cycles_per_us(),
		uart: log.raw,
		samples: sim.samplesFor(uid),
		sampleCount: sim.sampleCount,
		rawDropped: log.rawDropped,
		firmwareLog: log.snapshot(),
		edges: sim.sensor?.edges ?? [],
		edgeCount: sim.sensor?.edgeCount ?? 0,
		modelInputs: inputs.flatMap(({ ref, uid, env }) => (env?.events ?? []).map(event => ({ ...event, ref, uid }))).sort((a, b) => a.simUs - b.simUs),
		inputCount: inputs.reduce((sum, { env }) => sum + (env?.count ?? 0), 0),
		frames: sim.sensor?.frames ?? [],
		transactions: sim.sensor?.transactions ?? 0,
	};
}

export interface Run {
	startedAt: string;
	file: string;
	controller?: { uid: string; ref: string };
	connections: ReturnType<typeof describeConnections>;
}

export function exportLog(run: Run, data: ReturnType<typeof capture>, stopped: boolean, format: 'txt' | 'jsonl', raw = false) {
	const esp = data.logFormat === 'esp_log' && !(raw && format === 'txt');
	const { lines, dropped } = data.firmwareLog;
	const prefix = run.controller ? `${run.controller.ref.replace(/[^\w-]/g, '_')}-` : '';
	const name = `${esp ? 'esp' : 'firmware'}-log-${prefix}${run.startedAt.replace(/\D/g, '')}.${format}`;
	if (format === 'txt') {
		const info = esp ? [`ESP_LOG ${lines.length} lines`, `dropped ${dropped}`] : [data.target, 'UART', `dropped ${data.rawDropped} chars`];
		const header = [...(run.controller ? [run.controller.ref] : []), run.file, run.startedAt, ...info].join(' | ');
		return { name, content: `${header}\r\n${esp ? [...lines, ''].join('\r\n') : data.uart}` };
	}
	const records: object[] = [{
		type: 'run',
		schema: 'eda-cosim.log.v1',
		...run,
		stopped,
		simUs: data.simUs,
		profile: data.profile,
		target: data.target,
		logFormat: data.logFormat,
		...(esp && { espLogDropped: dropped, espLogLineLimit: 4096 }),
		uartDroppedChars: data.rawDropped,
		busCoverage: data.wire ? 'raw-voltage-probes-only' : data.coupled && !data.hasSensor ? 'gpio-only' : 'routed-model-transactions-only',
		// The scheduler tick rate is not the processor's programmable core clock.
		clock: data.wire ? 'pin-deadlines' : data.coupled ? 'plugin-simulide-c3' : 'plugin-c3',
		ticksPerUs: data.ticksPerUs,
		electricalModel: data.wire ? 'nodal-pwl-be-30ohm' : data.coupled ? 'simulide-gpio-30ohm-positive-out' : 'plugin-dc-30ohm-positive-out',
		samplesDropped: data.sampleCount - data.samples.length,
		modelInputsDropped: data.inputCount - data.modelInputs.length,
		gpioEventsDropped: data.edgeCount - data.edges.length,
		busDropped: data.transactions - data.frames.length,
	}];
	for (const [index, text] of (esp ? lines : []).entries()) {
		const match = /^([EWIDV])\s+\(([^)]+)\)\s([^:]+):\s?(.*)$/s.exec(text);
		records.push({
			type: 'esp_log',
			sequence: dropped + index + 1,
			level: match?.[1],
			firmwareTime: match?.[2],
			tag: match?.[3].trim(),
			message: match?.[4],
			text,
		});
	}
	for (const sample of data.samples)
		records.push({ type: data.coupled ? 'solver_sample' : 'dc_sample', ...sample });
	for (const frame of data.frames)
		records.push({ type: 'bus', ...frame });
	for (const edge of data.edges)
		records.push({ type: 'gpio_level', ...edge });
	for (const input of data.modelInputs)
		records.push({ type: 'model_input', ...input });
	records.push({ type: 'uart', text: data.uart });
	return { name, content: `${records.map(row => JSON.stringify(row)).join('\n')}\n` };
}
