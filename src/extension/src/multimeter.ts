import type { Board } from './board.ts';
import type { Terminal } from './probes.ts';
import type { Simulation } from './session.ts';
import { branchReadings, resistorReadings } from './readings.ts';

export interface MeterSelection {
	positive?: string;
	negative?: string;
	device?: string;
	average?: boolean;
}

const windowUs = 50_000;
type Value = number | null;
interface Point { at: number; values: Value[] }

// Samples start a piecewise-constant interval on the solver clock. In particular,
// extra I²C edges during a PWM high pulse must not increase its weight.
class RollingMean {
	private points: Point[] = [];
	private start = 0;

	add(at: number, values: Value[]) {
		const p = this.points;
		const last = p.at(-1);
		if (last && (at < last.at || last.values.length !== values.length)) {
			p.length = this.start = 0;
		}
		while (this.start + 1 < p.length && p[this.start + 1].at <= at - windowUs)
			this.start++;
		if (this.start >= 512 && this.start * 2 >= p.length) {
			p.splice(0, this.start);
			this.start = 0;
		}
		if (p.length && last?.at === at)
			last.values = values;
		else if (!p.length || values.some((v, i) => v !== last!.values[i]))
			p.push({ at, values });
	}

	read(at: number) {
		const first = this.points[this.start];
		const coverageUs = Math.min(windowUs, Math.max(0, at - first.at));
		const mean: Value[] = first.values.map(() => coverageUs === windowUs ? 0 : null);
		if (coverageUs < windowUs)
			return { coverageUs, mean };
		for (let i = this.start; i < this.points.length; i++) {
			const item = this.points[i];
			const span = (this.points[i + 1]?.at ?? at) - Math.max(item.at, at - windowUs);
			if (span <= 0)
				continue;
			for (const [j, v] of item.values.entries()) {
				const total = mean[j];
				mean[j] = v === null || total === null ? null : total + v * (span / windowUs);
			}
		}
		return { coverageUs, mean };
	}
}

function sample(board: Board, sim?: Simulation, uid?: string, hot?: Terminal, cold?: Terminal) {
	const engine = sim?.engine;
	const voltage = hot && cold && engine && 'readVoltage' in engine ? engine.readVoltage(hot.net, cold.net) : null;
	const branches = [];
	if (uid && sim && engine && 'measurements' in engine) {
		branches.push(...branchReadings(sim, new Set([uid])), ...resistorReadings(board, sim.state.loads.filter(load => load.uid === uid)));
	}
	return { voltage, branches };
}

type Reading = ReturnType<typeof sample>;
function values({ voltage, branches }: Reading) {
	return [voltage, ...branches.flatMap(b => [b.ma, b.drop, b.mw])];
}

// Resolve all selections against the active board. A new selection, a changed
// topology or a restarted session cannot inherit a previous measurement.
export function meterSnapshot(board: Board, points: Terminal[], sim: Simulation | undefined, query: MeterSelection) {
	const terminals = points.map(({ id, label }) => ({ id, label }));
	const devices = board.parts.filter(p => !board.controllers.some(c => c.part.uid === p.uid)).map(({ uid, ref }) => ({ uid, ref }));
	const hot = points.find(p => p.id === query.positive);
	const cold = points.find(p => p.id === query.negative);
	const uid = devices.find(p => p.uid === query.device)?.uid;
	const us = sim ? sim.cpu.cycles() / sim.cpu.cycles_per_us() : null;
	const average = query.average === true;
	const meta = { terminals, devices, positive: hot?.id, negative: cold?.id, device: uid, us, average, coverageUs: 0 };
	const current = sample(board, sim, uid, hot, cold);
	if (!average || !sim || us === null || !(uid || (hot && cold))) {
		if (sim)
			sim.meter = undefined;
		return { ...meta, ...current };
	}
	const key = JSON.stringify([uid, hot?.net, cold?.net, current.branches.map(b => b.path)]);
	if (sim.meter?.key !== key) {
		const history = new RollingMean();
		history.add(us, values(current));
		sim.meter = {
			key,
			observe: at => history.add(at, values(sample(board, sim, uid, hot, cold))),
			read: at => history.read(at),
		};
	}
	const { coverageUs, mean } = sim.meter.read(us);
	return {
		...meta,
		coverageUs,
		voltage: mean[0],
		branches: current.branches.map((b, i) => ({ ...b, ma: mean[i * 3 + 1], drop: mean[i * 3 + 2], mw: mean[i * 3 + 3] })),
	};
}
