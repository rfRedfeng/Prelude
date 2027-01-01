import models from './esp.json' with { type: 'json' };

// The same eight builds serve the schematic, CLI and MCP. P4 uses distinct
// ROMs and firmware per revision. Never fall back to the other revision.
export const espBuilds = Object.freeze(['c3', 's3', ...models.map(m => m.key)]);
export const espAssets = Object.freeze(espBuilds.flatMap(key => [key + '.wasm', key + '.rom']));
export const espBusCapabilities = Object.freeze([
	'gpio.matrix', 'gpio.bitbang.i2c', 'gpio.bitbang.spi', 'i2c0.master',
	'spi2.master.mode0', 'spi2.master.mode3', 'spi2.half-duplex', 'spi2.command-address-dummy', 'spi2.dma.tx-rx',
	'uart0.console', 'uart1.8n1', 'uart1.dma.tx-rx',
]);
export const espBusScope = 'GPIO 矩阵、I²C0 主机、SPI2 模式 0/3 全双工或分段半双工、UART1 8N1、SPI2 与 UART1 双向 DMA';
export const espBusLimits = Object.freeze([
	'功能计时，仅 I²C0 主机和 SPI2 单线 MSB 优先，未接出射频',
	'UART1 非反相 8N1，UHCI0 定长收包，单次发送至多 4096 字节，经典 ESP32 轮询 EOF',
]);
