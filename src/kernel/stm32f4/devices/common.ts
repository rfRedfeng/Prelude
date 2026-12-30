import { ticksPerUs } from '../clocks.ts';

export const TICKS = ticksPerUs;
export const SECOND = 1_000_000 * TICKS;

export interface Registers {
	read(offset: number, effects: boolean): number;
	write(offset: number, value: number): void;
}

export function only(name: string, value: number, supported: number) {
	if (value & ~supported)
		throw Error(name + ' 未建模配置位 0x' + ((value & ~supported) >>> 0).toString(16));
}

export function unknown(name: string, offset: number): never {
	throw Error(name + ' 尚未支持寄存器 +0x' + offset.toString(16));
}
