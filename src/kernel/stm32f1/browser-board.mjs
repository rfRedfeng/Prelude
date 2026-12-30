import { advance, startWith } from './fixture.mjs';

export async function checkBoard(files) {
	const currents = {};
	for (const name of ['button', 'thermal']) {
		const sim = await startWith(async name => files.get(name), name);
		try {
			const input = name === 'button' ? [false, true, false] : [30, 28, 30];
			currents[name] = input.map(value => {
				if (name === 'button') sim.engine.setContact('SW1', value);
				else sim.sensor.model.set('temperature', value);
				return advance(sim, name === 'button' ? 30 : 45000);
			});
		}
		finally {
			sim.engine.stop();
			sim.cpu.free();
		}
	}
	return currents;
}
