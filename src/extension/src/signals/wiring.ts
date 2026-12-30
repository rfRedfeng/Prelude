import type { Wiring } from '../../../core/devices/wiring.ts';
import type { Board, Part } from '../board.ts';
import { terminal as netFor } from '../../../core/devices/wiring.ts';
import { definition, sensorAdapter } from '../registry.ts';

export const terminal = (part: Part, role: string) => netFor(part, role, definition);

export function sensorWiring(board: Board, root: (net: string) => string, high: string, low: string) {
	if (!board.pinSimulation && board.sensors.length > 1)
		throw new Error('多个传感器需要逐位电气内核');
	const devices = new Map<string, Wiring>();
	const warnings: string[] = [];
	for (const profile of new Set(board.sensors.map(p => p.profile))) {
		const sensors = board.sensors.filter(p => p.profile === profile);
		const resolved = sensorAdapter(profile).resolve({ ...board, sensors }, root, high, low, definition);
		for (const [uid, wiring] of resolved.devices)
			devices.set(uid, wiring);
		warnings.push(...resolved.warnings);
	}
	return { devices, warnings };
}
