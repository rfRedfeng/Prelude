// An engine owns all instruction state, MMIO, pin routing and peripheral
// deadlines. The bus only sees terminals. Terminal IDs have no 32-bit limit.
export const event = { pads: 8, stopped: 16 };

export interface PadDrive {
	high: boolean;
	low: boolean;
	pullUp: boolean;
	pullDown: boolean;
	outputOhms?: number;
	pullOhms?: number;
}

// Optional read-only configuration. An electrically released pin can still
// be an open-drain output. Only its processor knows the programmed mode.
export interface PinConfiguration {
	mode: 'input' | 'output' | 'alternate' | 'analog';
	type?: 'open-drain' | 'push-pull';
	function?: string;
}

// Chip-facing side of the electrical boundary. One drive per terminal.
export interface PinPort {
	pad: (terminal: number) => PadDrive;
	// Synchronously consume the solved levels. The caller reuses the map.
	receive: (levels: ReadonlyMap<number, boolean>, volts: ReadonlyMap<number, number | null>, vdd: number, now?: number) => void | boolean;
}

// Trusted, edge-driven component bound to existing board nets. A true return
// from receive requests another solve at the same timestamp.
export interface PinDevice {
	uid: string;
	ref: string;
	nets: ReadonlyMap<number, string>;
	port: PinPort;
	readonly next?: number;
	stop?: () => void;
}

// The scheduling rate stays fixed even when firmware switches a clock source.
export interface ClockSnapshot {
	ticksPerUs: number;
	ticks: number;
	timeUs: number;
	hclkHz?: number;
}

// Optional interface implemented by a processor, independent of firmware format.
// All snapshots are side-effect-free. Shared RAM belongs to the chip; PC,
// registers and executed instructions belong to the selected core (default 0).
export interface ProcessorDebug {
	readonly coreCount?: number;
	readonly pcAlignment?: number;
	readonly ram?: { start: number; length: number };
	state?(core?: number): 'ready' | 'waiting' | 'reset' | 'held';
	registers(core?: number): Record<string, number>;
	peek(address: number): number;
	nextInstruction(core?: number): number;
	retired(core?: number): number;
	pc?(core?: number): number;
	accesses?(core?: number): readonly { kind: 'read' | 'write'; address: number; bytes: number; value: number }[];
}

// Optional firmware-owned control loop. Values are published on firmware
// acknowledgment, never inferred from RAM or a controller part number.
export interface PidStatus {
	ready: 1;
	kp: number;
	ki: number;
	kd: number;
	target: number;
	feedback: number;
	duty: number; // percent
	saturated?: boolean; // explicit firmware limit flag, when available
	periodUs: number;
	seq: number;
	ack: number;
}

export interface TimedChip extends PinPort {
	pidStatus?: () => PidStatus | undefined;
	/** Hold reset while absolute circuit time and other devices continue. */
	setPowered?: (enabled: boolean) => void;
	coldBoot?: (flash?: Uint8Array) => TimedChip;
	pinConfiguration?: (terminal: number) => PinConfiguration | undefined;
	// Non-destructive debugger views, in the processor's own clock domain.
	readonly debug?: ProcessorDebug;
	setInput?: (name: string, value: unknown) => boolean;
	run: (absoluteCycle: number) => number;
	// Optional fast path for same-frequency MCUs. Advance exactly one cycle.
	tickOne?: () => number;
	cycles: () => number;
	cycles_per_us: () => number;
	uart: () => string;
	// An engine with no UART may return an empty string as a compatibility stub.
	readonly uartObserved?: boolean;
	// A detached copy of the device's entire flash, taken before free().
	flashSnapshot?: () => Uint8Array | undefined;
	free: () => void;
	// A GPIO-only implementation can omit all three peripheral hooks.
	readonly next?: number;
	readonly fault?: string;
	// Only counters actually supported by this implementation may appear, including real zeroes.
	interruptCounts?: () => Record<string, number>;
	update?: (now: number, flags: number) => boolean;
}

export type AssetReader = (file: string) => Promise<Uint8Array>;
export interface ProcessorEngine {
	id: string;
	supports: (target: string) => boolean;
	boot: (target: string, image: Uint8Array, asset: AssetReader) => Promise<TimedChip>;
}
