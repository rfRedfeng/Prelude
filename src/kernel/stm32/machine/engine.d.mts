// Narrow view of the generated upstream module used by the host.
export function inflateRaw(bytes: Uint8Array): Uint8Array;
export function bind(bytes: Uint8Array): {
	prelude_hclk(): number;
	prelude_changes(): number;
	prelude_gpio(bank: number): Uint32Array;
	gpio_set_input(bank: number, pin: number, high: boolean): void;
};
export function createEmulator(options: object): Promise<{
	preludeCpu: {
		get_pc(): number; get_ipsr(): number; get_primask(): number; get_msp(): number;
		sleeping(): boolean; mem_read(address: number, size: number): Uint8Array; fault_pc(): number;
	};
	step(count: number): { instCount: number; stopped: boolean; halted: boolean };
	getRegisters(): Record<string, number>;
	drainUart(): string;
	close(): void;
}>;
