import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';

// Match a conventional astable by its terminals, never by a demo's designators.
// The reference is an ideal textbook estimate. Measured edges remain authoritative.
export function timerReference(board: RuntimeCircuit, output: string, resistance: ReadonlyMap<string, number>, capacitance: ReadonlyMap<string, number>) {
	const matches = (p: RuntimePart, a: string, b: string) =>
		(p.nets[1] === a && p.nets[2] === b) || (p.nets[2] === a && p.nets[1] === b);
	const timers = board.parts.filter(p => p.model === 'NE555' && p.nets[3] === output);
	if (timers.length !== 1) return;
	const { nets:n, ref } = timers[0];
	if (n[2] !== n[6] || n[4] !== n[8] || new Set([n[8], n[7], n[2], n[1]]).size !== 4) return;
	const a = board.resistors.filter(p => matches(p,n[8],n[7]));
	const b = board.resistors.filter(p => matches(p,n[7],n[2]));
	const c = board.parts.filter(p => p.farads && matches(p,n[2],n[1]));
	if (a.length !== 1 || b.length !== 1 || c.length !== 1) return;
	const ra = resistance.get(a[0].uid) ?? a[0].ohms!, rb = resistance.get(b[0].uid) ?? b[0].ohms!;
	const farads = capacitance.get(c[0].uid) ?? c[0].farads!;
	if (!ra || !rb) return;
	return { ref, ra, rb, farads, hz: 1 / (Math.LN2 * (ra + 2 * rb) * farads), duty: 100 * (ra + rb) / (ra + 2 * rb) };
}
