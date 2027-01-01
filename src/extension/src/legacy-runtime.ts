import type { Plan } from './port-engine.ts';
import type { RuntimeConfig } from './timed-runtime.ts';
import init, { WasmEmulator } from 'esp-emu';
import pb from 'esp-protocol';

import type { PortEngine } from './port-engine.ts';
import { cpuFactory, definition, sensorAdapter, sensorFactory } from './registry.ts';
import { Simulation } from './session.ts';

// Keep the transaction-based compatibility path out of
// both the port-level algorithm and the panel command handlers.
export async function createLegacyRuntime(config: RuntimeConfig, plan?: Plan) {
	const { board, image, asset, electrical, inputs, variations } = config;
	if (!image) throw Error('请先导入固件');
	await init({ module_or_path: await asset('cpu.wasm') });
	if (plan)
		throw new Error('此构建没有电气内核');
	const cpu = cpuFactory(board.mcu.profile)(WasmEmulator);
	let solver: PortEngine | undefined;
	try {
		const sim = new Simulation(board, cpu, image.bytes, electrical, solver);
		if (sim.state.wiring) {
			const sensor = board.sensors[0];
			const { legacyAsset } = sensorAdapter(sensor.profile);
			if (!legacyAsset) throw new Error(sensor.ref + ' 需要逐位电气内核');
			const binary = await asset(legacyAsset);
			sim.sensor = await sensorFactory(sensor.profile)(cpu, sim.state.wiring, binary, pb.esp_cosim.v1, definition(sensor.profile));
			sim.sensor.environment.configure(0, inputs.get(sensor.uid)!, variations?.get(sensor.uid));
		}
		return sim;
	}
	catch (error) {
		cpu.free();
		throw error;
	}
}
