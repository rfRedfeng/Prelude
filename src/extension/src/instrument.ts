import type { Board } from './board.ts';
import { targets } from './firmware.ts';
import { definition } from './registry.ts';

export interface Tap {
	channel: 'A' | 'B';
	io: number;
	net: string;
	pad: string;
	x: number;
	y: number;
}

// coordinate() has already resolved the rail symbols to GND and 3V3.
// Indexed signal nets also retain their physical line for a continuity check.
export function connectedPad(board: Board, io: number) {
	const net = board.gpio.get(io);
	const pad = definition(board.mcu.profile).pins.find(p => targets.get(board.mcu.profile).terminals.get(p.role) === io)?.number;
	const pin = board.mcu.pins.find(p => p.number === pad);
	if (!net || !pad || !pin || board.mcu.nets[Number(pad)] !== net)
		throw new Error('请选择图上已接线的信号脚');
	if (net !== '3V3' && net !== 'GND') {
		const points = /^wire-\d+$/.test(net) && board.wires[Number(net.slice(5))]?.line.flat();
		if (!points || !points.some((x, i) => i % 2 === 0 && x === pin.x && points[i + 1] === pin.y))
			throw new Error('探测脚与仿真网断开');
	}
	return { io, net, pad: board.mcu.physical?.[pad] ?? pad, x: pin.x, y: pin.y };
}

// Logical taps are read-only. Native instruments have their own model and designator checks.
export function locate(board: Board, channel: 'A' | 'B', io: number): Tap {
	const pad = connectedPad(board, io);
	if (!pad.net.startsWith('wire-'))
		throw new Error('请选择图上已接线的信号脚');
	return { channel, ...pad };
}

export function connect(board: Board, taps: Tap[], channel: 'A' | 'B', io: number | null) {
	if (!['A', 'B'].includes(channel))
		throw new Error('未知探测通道');
	if (io === null)
		return taps.filter(t => t.channel !== channel);
	const next = locate(board, channel, io);
	if (taps.some(t => t.channel === channel || t.net === next.net))
		throw new Error('通道或网络已接入，请先断开');
	return [...taps, next].sort((a, b) => a.channel.localeCompare(b.channel));
}
