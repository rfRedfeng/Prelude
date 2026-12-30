import type { Board, Part } from '../board.ts';
import { i2cWiring, terminal as netFor } from '../../../core/devices/wiring.ts';
import { definition, sensorAdapter } from '../registry.ts';

export const terminal = (part: Part, role: string) => netFor(part, role, definition);

export function sensorWiring(board: Board, root: (net: string) => string, high: string, low: string) {
	if (!board.pinSimulation && board.sensors.length > 1)
		throw new Error('多个传感器需要逐位电气内核');
	const i2c: Part[] = [], issues: string[] = [];
	for (const part of board.sensors) {
		const adapter = sensorAdapter(part.profile);
		if (!board.pinSimulation && !adapter.legacyAsset)
			throw new Error(part.ref + ' 需要逐位电气内核');
		if (adapter.address) i2c.push(part);
		else issues.push(...adapter.check?.(board, part, root, high, low, definition) ?? []);
	}
	const { devices, warnings } = i2cWiring(board, i2c, root, high, low, definition,
		(part, port) => sensorAdapter(part.profile).address!(part, port, high, low, definition));
	return { devices, warnings: [...issues, ...warnings] };
}
