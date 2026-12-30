import type { Board } from '../board.ts';
import { CircuitSolvers } from '../../../core/solver/solver.ts';
import { Network } from './network.ts';

export type { BranchReading, CircuitSolver, SolverFactory } from '../../../core/solver/solver.ts';
export { CircuitSolvers };

// The extension owns its registrations. Other hosts can select their own solver.
export const solvers = new CircuitSolvers<Board>();
solvers.register('nodal', (board, settings, mhz) => new Network(board, settings, mhz));
