// Pure data and typed boundaries shared by host assemblers and trusted model packages.
import type { ProcessorEngine } from '../../kernel/port.ts';
export type { AssetReader, PadDrive, PinDevice, PinPort, ProcessorEngine, TimedChip } from '../../kernel/port.ts';
export { event } from '../../kernel/port.ts';

export interface Definition {
	$schema?: string;
	id: string;
	version: number;
	category: string;
	driver: string;
	match: { lcsc?: string; manufacturer: string; mpn: string; footprint: string };
	pins: { role: string; label: string; number: string }[];
	inputs: { name: string; unit: string; min: number; max: number; initial: number }[];
	bus: { kind: string; address?: number; mode?: number; order?: string; profile?: string; lowUs?: number; highUs?: number; baud?: number; format?: string };
}

export interface Target {
	id: string;
	label: string;
	architecture: string;
	terminals: ReadonlyMap<string, number>;
	extensions: string[];
	limit: number;
	sramBytes?: number;
	hint: string;
	supplyHint?: string;
	imageLabel?: string;
	power: number[];
	ground: number[];
	optionalGround?: number[];
	optional?: string[];
	inspect: (bytes: Uint8Array) => void;
	engine: string;
}

export interface Device { uid: string; profile: string }
export interface Image extends Device { target: string; name: string; bytes: Uint8Array }
export interface AssetDescriptor { id: string; sha256: string }

export interface EnginePackage {
	api: 1;
	engine: ProcessorEngine;
	timing: 'functional' | 'cycle';
	assets: readonly string[];
	capabilities: readonly string[];
	limitations: readonly string[];
}

export interface ProcessorPackage {
	device: Definition;
	target: Target;
	backend: EnginePackage;
}

// Visible pixels, left to right, MSB first. Each scanline starts on a new byte.
export interface DisplayFrame {
	uid: string;
	ref: string;
	profile: string;
	kind: 'oled' | 'lcd';
	address: number;
	sda: string;
	scl: string;
	writes: number;
	transactions: number;
	width: number;
	height: number;
	on: boolean;
	pixels: number[];
	lines?: string[];
	backlight?: boolean;
	warnings?: string[];
}
