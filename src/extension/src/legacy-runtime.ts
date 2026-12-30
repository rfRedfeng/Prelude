import type { Plan } from './port-engine.ts';
import type { RuntimeConfig } from './timed-runtime.ts';
import init, { WasmEmulator } from 'esp-emu';
import pb from 'esp-protocol';
import loadKernel from 'simulide-kernel';
import { PortEngine } from './port-engine.ts';
import { cpuFactory, definition, sensorAdapter, sensorFactory } from './registry.ts';
import { Simulation } from './session.ts';

// Keep the optional SimulIDE and transaction-based compatibility path out of
// both the port-level algorithm and the panel command handlers.
export async function createLegacyRuntime(config: RuntimeConfig, plan?: Plan) {
	const { board, image, asset, electrical, inputs, variations } = config;
	await init({ module_or_path: await asset('cpu.wasm') });
	const kernel = plan && loadKernel ? await loadKernel({ wasmBinary: await asset('sim.wasm'), locateFile: path => path }) : undefined;
	if (plan && !kernel)
		throw new Error('此构建没有电气内核');
	const cpu = cpuFactory(board.mcu.profile)(WasmEmulator);
	let solver: PortEngine | undefined;
	try {
		if (kernel && plan) {
			solver = new PortEngine(kernel, cpu, image.bytes, plan);
			for (const [uid, value] of electrical.resistance)
				solver.setLoad(uid, value);
		}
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
		solver?.stop();
		cpu.free();
		throw error;
	}
}
