declare module 'esp-emu' {
	export default function init(options: { module_or_path: Uint8Array }): Promise<unknown>;
	export const WasmEmulator: new (chip: 'esp32c3') => import('./session.ts').Cpu;
}
declare module 'esp-protocol' {
	const pb: { esp_cosim: { v1: import('./sensor.ts').Protocol } };
	export default pb;
}
declare module 'simulide-kernel' {
	const load: undefined | ((init: { wasmBinary: Uint8Array; locateFile: (path: string) => string }) => Promise<import('./port-engine.ts').Kernel>);
	export default load;
}
declare module 'simulide-original' {
	const handle: undefined | ((event: string, props: Record<string, unknown>) => Promise<void>);
	export default handle;
}
