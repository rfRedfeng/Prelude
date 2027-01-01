import type { Frame } from './port-engine.ts';
import type { Simulation } from './session.ts';
import { bindPorts } from './port-engine.ts';

// Used only by the archived instrument trace reader.
export function planSession(view: {
	board: Parameters<typeof bindPorts>[1]; measured: number[]; connected: boolean;
	ownsOutput: boolean; paused: boolean; xml: string; resistorOrder: string[];
}) {
	const { board, measured } = view;
	if (!view.connected || (!view.ownsOutput && !view.paused) || !measured.length)
		throw new Error('请在 GPIO 上接入原生探针或示波器再启动');
	// The archived probe capture contains only resistor instance bindings.
	// Live independent sheets are assembled by standalonePlan instead.
	if (board.leds.length || board.switches.length || board.resistors.some(r => !r.ohms))
		throw new Error('原生探针回放缺少灯、开关或跳线的实例映射，请从独立图页启动');
	const plan = bindPorts(view.xml, board, view.resistorOrder);
	for (const io of measured) {
		const device = plan.drivers.find(d => d.io === io);
		if (!device || !plan.meterKeys.some(key => device.probe.endsWith(`-${key}`)))
			throw new Error(`示波器与 GPIO${io} 的求解端点不匹配`);
	}
	return plan;
}

// Keep all samples belonging to original instruments. Internal gate currents
// and feedback probes have no editor counterparts. Never fabricate timestamps.
export function runInterval(sim: Simulation, count: number, collectFrames = true) {
	const engine = sim.engine!;
	if ('runInterval' in engine)
		return engine.runInterval(sim, count, collectFrames);
	const packet: Frame = {};
	for (let i = 0; i < count; i++) {
		const result = engine.step(sim.sensor && 'service' in sim.sensor ? sim.sensor.service : undefined);
		if (!result)
			break;
		sim.console.append(result.uart);
		for (const [channel, values] of Object.entries(collectFrames ? result.frame : {})) {
			if (!engine.visible(channel))
				continue;
			if (channel.startsWith('Wire-'))
				packet[channel] = values;
			else (packet[channel] ??= []).push(...values);
		}
		sim.state.ports = new Map(engine.levels);
		if (sim.recorder) {
			sim.recorder.observe(engine.samplePs, engine.nodes);
			sim.recorder.advance(engine.elapsedPs);
		}
		sim.state.levels.clear();
		for (const [uid, ma] of engine.lightCurrents)
			sim.state.currents.set(uid, ma);
		sim.out = sim.enabled = 0;
		for (const [io, { volts, drive, quality }] of engine.levels) {
			if (volts !== null && quality === 'valid')
				sim.state.levels.set(io, volts >= 0.7 * 3.3);
			if (drive !== null)
				sim.enabled |= 1 << io;
			if (drive)
				sim.out |= 1 << io;
		}
		sim.recordSample(engine.samplePs / 1e6);
	}
	sim.state.warnings = [...sim.board.warnings];
	for (const io of sim.board.gpio.keys()) {
		const pad = engine.levels.get(io);
		if (pad?.quality === 'floating')
			sim.state.warnings.push(`GPIO${io} 高阻，未注入`);
		if (pad?.quality === 'transition')
			sim.state.warnings.push(`GPIO${io} 电压位于过渡区，未注入`);
	}
	for (const load of sim.state.loads) {
		const r = sim.board.resistors.find(r => r.uid === load.uid)!;
		load.r = sim.electrical.resistance.get(r.uid) ?? r.ohms!;
		load.drop = engine.voltage(r.nets[1], r.nets[2]);
		load.ma = load.drop === null || !load.r ? null : 1000 * load.drop / load.r;
	}
	return packet;
}
