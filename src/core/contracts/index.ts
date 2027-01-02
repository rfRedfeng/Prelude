// Pure data and typed boundaries shared by host assemblers and trusted model packages.
import type { ProcessorEngine } from '../../kernel/port.ts';
export type { AssetReader, ClockSnapshot, PadDrive, PinDevice, PinPort, ProcessorDebug, ProcessorEngine, TimedChip } from '../../kernel/port.ts';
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

// Hosts provide only files selected by the user. The processor package
// owns file roles, address maps and validation, without filesystem access.
export interface FirmwareFile { name: string; bytes: Uint8Array }
export interface FirmwareImporter {
	manifests: readonly string[];
	required: (file: FirmwareFile) => readonly string[];
	assemble: (files: readonly FirmwareFile[]) => FirmwareFile & { summary?: string };
	flash?: {
		defaults: readonly { label: string; offset: number }[];
		write: (files: readonly (FirmwareFile & { offset: number })[], base?: Uint8Array) => FirmwareFile & { summary?: string };
	};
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
	/** Equivalent core load at 3.3 V. Excludes output drivers. */
	nominalMa?: number;
	imageLabel?: string;
	importer?: FirmwareImporter;
	/** Convert an explicitly selected Intel HEX file to a flat boot image. */
	decodeHex?: (file: Uint8Array, capacity: number) => Uint8Array;
	power: number[];
	ground: number[];
	optionalGround?: number[];
	optional?: string[];
	/** Terminals added to a legacy diagram as a single group. */
	legacyOmitted?: string[];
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
