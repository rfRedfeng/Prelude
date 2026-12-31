// The serializable side contains only electrical information. Terminal names are
// model roles, never the symbol's physical pin number or a CPU's GPIO index.
export interface Identity {
	uid: string;
	ref: string;
}

interface Values {
	ohms?: number;
	farads?: number;
	beta?: number;
}

export interface CircuitPart extends Identity, Values {
	profile: string;
	version: number;
	terminals: Record<string, string | null>;
}

export interface CircuitIR {
	version: 1;
	supply: { power: string; ground: string; volts: number };
	parts: CircuitPart[];
	omitted: Identity[];
}

// Structural ports allow an application to supply an isolated registry.
export interface CircuitModel {
	id: string;
	category: string;
	version: number;
	pins: readonly { number: string; role: string }[];
}

export interface CircuitTarget {
	legacyOmitted?: readonly string[];
	label: string;
	terminals: ReadonlyMap<string, number>;
	power: readonly number[];
	ground: readonly number[];
	optionalGround?: readonly number[];
	supplyHint?: string;
}

export interface CircuitModels {
	definition: (profile: string) => CircuitModel;
	targets: { get: (profile: string) => CircuitTarget };
}

export interface RuntimePart extends Identity, Values {
	profile: string;
	model: string;
	/** Indexed by one-based model terminal number. Each open pin has a unique node. */
	nets: string[];
}

export interface ControllerBinding {
	part: RuntimePart;
	gpio: Map<number, string>;
}

export interface RuntimeCircuit {
	parts: RuntimePart[];
	omitted?: Identity[];
	controllers: ControllerBinding[];
	mcu: RuntimePart;
	gpio: Map<number, string>;
	leds: RuntimePart[];
	sensors: RuntimePart[];
	switches: RuntimePart[];
	resistors: RuntimePart[];
	warnings: string[];
	pinSimulation?: boolean;
}

export interface Electrical {
	vdd: number;
	resistance: Map<string, number>;
}

export class CircuitError extends Error {
	readonly code: string;
	readonly path: string;
	constructor(code: string, path: string, detail: string) {
		super(`${path} · ${detail}`);
		this.name = 'CircuitError';
		this.code = code;
		this.path = path;
	}
}
