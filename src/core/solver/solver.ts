import type { RuntimeCircuit, Electrical } from '../circuit/types.ts';
import { Network } from './network.ts';

export interface Branch { a: string; b: string; r: number; drop: number }

export interface BranchReading {
	uid: string;
	ref: string;
	path: string;
	drop: number | null;
	ma: number | null;
	vin?: number | null;
	vout?: number | null;
	temperatureC?: number;
	watts?: number;
	status?: string;
}

// Deadlines are absolute ticks of the shared clock. drive may be called
// several times at one tick. Only advance commits capacitor history.
export type TerminalCurrent = (uid: string, pin: number, outMA: number) => void;

export interface CircuitSolver {
	/** Solved current from a chip's output back into its supply, excluding normal sinking paths. */
	reverseCurrentMa?: (part: import('../circuit/types.ts').RuntimePart) => number | undefined;
	terminalCurrents?: (emit: TerminalCurrent) => void;
	readonly dynamicVdd?: boolean;
	readonly v: Map<string, number>;
	readonly floating: Set<string>;
	readonly next: number;
	drive: (drivers: Branch[], contacts: Set<string>, now: number) => void;
	advance: (now: number) => void;
	digital: (net: string) => boolean;
	voltage: (a: string, b: string) => number | null;
	currents: () => Map<string, number>;
	measurements: (selected?: ReadonlySet<string>) => BranchReading[];
	setCapacitance?: (uid:string, farads:number) => void;
	setPower?: (uid: string, name: string, value: number) => void;
	dispose?: () => void;
}

export type SolverFactory<B extends RuntimeCircuit = RuntimeCircuit> = (board: B, settings: Electrical, cyclesPerUs: number) => CircuitSolver;

export class CircuitSolvers<B extends RuntimeCircuit = RuntimeCircuit> {
	private entries = new Map<string, SolverFactory<B>>();

	register(id: string, factory: SolverFactory<B>) {
		if (!id || typeof factory !== 'function' || this.entries.has(id))
			throw new Error(`无效或重复的电路求解器 ${id}`);
		this.entries.set(id, factory);
	}

	get(id = 'nodal') {
		const factory = this.entries.get(id);
		if (!factory)
			throw new Error(`未安装电路求解器 ${id}`);
		return factory;
	}
}

export const createNodalSolver: SolverFactory = (board, settings, mhz) => new Network(board, settings, mhz);
