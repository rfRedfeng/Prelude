import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';
import type { CircuitSolver } from '../solver/solver.ts';
import type { Processor } from '../scheduler/processors.ts';
import { regulatorSpec } from '../devices/power.ts';

type Kind = '过压' | '倒灌超限';
interface Event { ref: string; kind: Kind; peak: number; us: number; detail: string }

export class PortAlarms {
	private readonly reverse = new Map<string, { ref: string; path: string; ma: number; us: number; limit?: number }>();
	private readonly differentials = new Map<string, { ref: string; reference: 'IN' | 'VCC'; delta: number; us: number }>();
	private readonly watches: { part: RuntimePart; a: string; b: string; limit?: number; builtIn: boolean; output?: string }[] = [];
	// Bound memory by the number of monitored ports. Latch short transients
	// even when the UI polls after the fault has cleared.
	private readonly events = new Map<string, Event>();
	constructor(board: RuntimeCircuit) {
		for (const part of board.parts) {
			const reg = part.model === 'LDO' ? regulatorSpec(part.profile) : undefined;
			const processor = board.controllers.find(c => c.part === part)?.supply;
			const native = reg?.maxVin ?? (part.model === 'NE555' ? 16 : processor ? 3.6 : undefined);
			const builtIn = native !== undefined && (part.maxVolts === undefined || native <= part.maxVolts);
			const limit = builtIn ? native : part.maxVolts;
			if (!limit && part.maxReverseMa === undefined && !['HIGH', 'BUCK'].includes(part.model)) continue;
			const pair = reg ? [reg.input, reg.ground] : processor ? [processor.positive, processor.negative]
				: part.ratingPins ?? (part.model === 'NE555' ? [8, 1] : [1, 2]);
			this.watches.push({ part, a: part.nets[pair[0]], b: part.nets[pair[1]], limit, builtIn,
				output: reg ? part.nets[reg.output] : part.model === 'NE555' ? part.nets[3] : undefined });
		}
	}
	private report(part: RuntimePart, kind: Kind, peak: number, us: number, detail: string) {
		const id = kind + '/' + part.uid;
		const prev = this.events.get(id);
		if (!prev || peak > prev.peak) this.events.set(id, { ref: part.ref, kind, peak, us, detail });
	}
	private backfeed(part: RuntimePart, path: string, ma: number, us: number) {
		if (!Number.isFinite(ma) || ma <= 1e-6 || ma <= (this.reverse.get(part.uid)?.ma ?? 0)) return;
		const limit = part.maxReverseMa;
		this.reverse.set(part.uid, { ref: part.ref, path, ma, us, limit });
		if (limit !== undefined && ma > limit + 1e-6)
			this.report(part, '倒灌超限', ma, us, path + ' ' + ma.toFixed(4) + ' mA，超过允许值 ' + limit + ' mA');
	}
	history() {
		return { reverse: [...this.reverse.values()], differential: [...this.differentials.values()] };
	}
	observe(net: CircuitSolver, us: number, processors: readonly Processor[] = []) {
		for (const p of processors) if (p.reverseIo >= 0)
			this.backfeed(p.binding.part, 'GPIO' + p.reverseIo + ' → VDD', p.reverseMa, us);
		for (const { part, a, b, limit, builtIn, output } of this.watches) {
			const v = net.voltage(a, b);
			if (v === null || !Number.isFinite(v)) continue;
			if (limit && Math.abs(v) > limit + 1e-6)
				this.report(part, '过压', Math.abs(v), us, a + ' 对 ' + b + ' ' + v.toFixed(3) + ' V，超过' + (builtIn ? '模型' : '设定') + '上限 ' + limit + ' V');
			if (output) {
				const delta = net.voltage(output, a);
				if (delta !== null && delta > 0.001 && delta > (this.differentials.get(part.uid)?.delta ?? 0))
					this.differentials.set(part.uid, { ref: part.ref, reference: part.model === 'NE555' ? 'VCC' : 'IN', delta, us });
			}
			// Do not reinterpret a voltage differential or a normal sink as injection.
			if (part.model === 'HIGH' || part.model === 'BUCK') {
				const ma = net.reverseCurrentMa?.(part);
				if (ma) this.backfeed(part, 'SW → VIN', ma, us);
			}
		}
	}
	get size() { return this.events.size; }
	messages() {
		return [...this.events.values()].map(e => e.ref + ' · ' + e.kind + ' · ' + e.detail + '（峰值时刻 ' + e.us.toFixed(3) + ' µs）');
	}
}
