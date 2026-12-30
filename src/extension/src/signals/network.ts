import type { Part } from '../board.ts';
import { Network as NodalNetwork } from '../../../core/solver/network.ts';

// Preserve the symbol's physical pin numbers in instrument readouts.
export class Network extends NodalNetwork {
	protected override terminal(part: Part, pin: string) { return part.physical?.[pin] ?? pin; }
}
