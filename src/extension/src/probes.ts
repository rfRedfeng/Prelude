import type { Board } from './board.ts';
import type { Clip } from './signals/recorder.ts';
import { definition } from './registry.ts';
const tag = 'Cosim Analyzer';
const owner = 'LA1';

export interface Terminal {
	id: string;
	label: string;
	net: string;
	x: number;
	y: number;
}
export interface Connection extends Terminal, Clip { primitive: string; ref: string }

// Return BOTH sides of an inline component. The labels describe the
// schematic, never which bus or protocol might be active on that pin.
export function terminals(board: Board, source: Board) {
	const points: Terminal[] = [];
	for (const part of board.parts) {
		const actual = source.parts.find(p => p.uid === part.uid)!;
		for (const pin of part.pins) {
			const n = Number(pin.number);
			const net = part.nets[n];
			if (!net || net.startsWith('\0') || points.some(p => p.x === pin.x && p.y === pin.y))
				continue;
			const pad = definition(part.profile).pins.find(p => p.number === pin.number)!;
			const pinLabel = pad.label === pin.number ? '' : ` ${pad.label}`;
			const name = actual.nets[n];
			const label = `${part.ref}.${part.physical?.[pin.number] ?? pin.number}${pinLabel}${name && !name.startsWith('\0') ? ` · ${name}` : ''}`;
			points.push({ id: JSON.stringify([part.uid, pin.number]), label, net, x: pin.x, y: pin.y });
		}
	}
	return points;
}

export function managed(p: ISCH_PrimitiveComponent) {
	return p.getState_OtherProperty()?.[tag] === owner;
}
