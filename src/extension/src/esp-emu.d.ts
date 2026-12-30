declare module 'esp-emu' {
	export default function init(options: { module_or_path: Uint8Array }): Promise<unknown>;
	export const WasmEmulator: new (chip: 'esp32c3') => import('./session.ts').Cpu;
}
declare module 'esp-protocol' {
	const pb: { esp_cosim: { v1: import('./sensor.ts').Protocol } };
	export default pb;
}
declare const PRELUDE_COMPAT: boolean;
