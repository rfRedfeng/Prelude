import { stm32Firmware } from '../stm32/image.ts';
import { machines, bootMachine, inspectMachine } from '../stm32/machine/st.ts';
import type { Definition, ModelEnvironment, ProcessorPackage } from '../sdk.ts';
import { bootSt, inspectSt, stModels } from './st.ts';
import { bootEsp, espModels, espPins, inspectEsp } from '../ESP/esp.ts';

const common = ['debug.step', 'debug.sram', 'debug.registers', 'gpio.input'];
function adapter(id: string, name: string, vendor: string, signals: string[]): Definition {
	const roles = ['VDD', id.startsWith('stm32') ? 'NRST' : 'EN', 'GND', 'EP', ...signals];
	return {
		id: id + '.debug.virtual.v1', driver: id + '.debug.pins', category: 'mcu', version: 1,
		match: { manufacturer: vendor, mpn: name + ' · 调试转接', footprint: 'virtual' },
		inputs: [], bus: { kind: 'pins' },
		pins: roles.map((role, index) => ({ number: String(index + 1), role, label: index ? role : '3V3' })),
	};
}

export function familyPackages(targets?: ReadonlySet<string>): ProcessorPackage[] {
	const result: ProcessorPackage[] = [];
	for (const m of stModels) {
		if (targets && !targets.has(m.id)) continue;
		const terminals = new Map<string, number>();
		for (let i = 0; i < 48; i++) if (m.mask[i >> 4] & (1 << (i & 15)))
			terminals.set('P' + 'ABC'[i >> 4] + (i & 15), i);
		const name = m.id.toUpperCase();
		const engine = m.id + '.gpio';
		result.push({
			device: adapter(m.id, name, 'STMicroelectronics', [...terminals.keys()]),
			target: {
				id: m.id, label: name + ' · GPIO 调试', architecture: m.f1 ? 'ARM Cortex-M3' : 'ARM Cortex-M4',
				terminals, engine, power: [1, 2], ground: [3], optionalGround: [4], optional: ['EP'], ...stm32Firmware(), limit: m.flash,
				hint: name + ' · ' + m.footprint + ' 虚拟转接 · Flash ' + m.flash / 1024 + ' KiB · 主 SRAM ' + m.bytes / 1024
					+ ' KiB · 仅通用 GPIO/整数指令，按信号名映射',
				inspect: bytes => inspectSt(m, bytes),
			},
			backend: {
				api: 1, timing: 'functional', assets: ['stm-family.wasm'],
				capabilities: [...common, 'gpio.push-pull', 'gpio.open-drain', 'gpio.pull'],
				limitations: ['仅虚拟转接的 A/B/C 端口和 GPIO 时钟门控，32 位寄存器访问', '复位时钟，无 PLL、FPU、DMA、CCM 与完整中断'],
				engine: {
					id: engine, supports: id => id === m.id,
					async boot(id, image, asset) {
						if (id !== m.id) throw Error('STM32 目标不符');
						return bootSt(m, await asset('stm-family.wasm'), image);
					},
				},
			},
		});
	}
	for (const m of espModels) {
		if (targets && !targets.has(m.id)) continue;
		const engine = m.id + '.rom';
		const pins = espPins(m);
		const limitations = ['默认分区表的合并 BIN，功能计时', 'I²C0 主机、UART1 8N1、SPI2 模式 0 全双工数据段及收发 DMA，未接出射频'];
		result.push({
			device: adapter(m.id, m.name, 'Espressif', pins.map(io => 'IO' + io)),
			target: {
				id: m.id, label: m.name + ' · GPIO 调试', architecture: m.arch, engine,
				legacyOmitted: pins.slice(3).map(io => 'IO' + io),
				terminals: new Map(pins.map(io => ['IO' + io, io])), power: [1, 2], ground: [3], optionalGround: [4], optional: ['EP'],
				extensions: ['.bin'], limit: 16 * 1024 * 1024, imageLabel: '导入合并 BIN',
				hint: m.name + ' · 虚拟转接 · ' + limitations.join('。'),
				inspect: bytes => inspectEsp(m, bytes),
			},
			backend: {
				api: 1, timing: 'functional', assets: [m.key + '.wasm', m.key + '.rom'],
				capabilities: [...common, 'gpio.push-pull', 'gpio.bitbang.i2c', 'gpio.bitbang.spi', 'spi2.master.mode0', 'spi2.dma.tx-rx', 'gpio.matrix', 'i2c0.master', 'uart1.8n1', 'uart0.console'], limitations,
				engine: {
					id: engine, supports: id => id === m.id,
					async boot(id, image, asset) {
						if (id !== m.id) throw Error('ESP 目标不符');
						return bootEsp(m, await asset(m.key + '.wasm'), await asset(m.key + '.rom'), image);
					},
				},
			},
		});
	}
	return result;
}

// Distinct profile and engine identifiers preserve drawings bound to the
// existing CPU-only or classroom targets, including identical part numbers.
export function machinePackages(targets?: ReadonlySet<string>): ProcessorPackage[] {
	const packages: ProcessorPackage[] = [];
	for (const [key, chip] of Object.entries(machines)) {
		const id = key + '.soc', engine = key + '.machine';
		if (targets && !targets.has(id)) continue;
		const terminals = new Map<string, number>();
		for (const port of chip.ports) for (let pin = 0; pin < 16; pin++)
			terminals.set('P' + port + pin, (port.charCodeAt(0) - 65) * 16 + pin);
		const limitations = ['虚拟端口按 SVD 命名，需核对封装与复用功能', '主核功能级计时，外设覆盖依上游与工程而定'];
		packages.push({
			device: adapter(id, key.toUpperCase() + ' · 上游整机', 'STMicroelectronics', [...terminals.keys()]),
			target: {
				id, engine, terminals, label: chip.label + ' · 上游整机', architecture: chip.architecture,
				power: [1, 2], ground: [3], optionalGround: [4], optional: ['EP'], ...stm32Firmware(chip.flashBase),
				limit: chip.flash_size, hint: chip.label + ' · ' + limitations.join('。'),
				inspect: image => inspectMachine(key, image),
			},
			backend: {
				api: 1, timing: 'functional', assets: ['stm32-machine.wasm', chip.svd + '.bin'],
				capabilities: [...common, 'gpio.push-pull', 'gpio.open-drain', 'gpio.pull', 'clock.hclk'], limitations,
				engine: {
					id: engine, supports: target => target === id,
					async boot(target, image, asset) {
						if (target !== id) throw Error('STM32 整机配置不匹配');
						return bootMachine(key, image, asset);
					},
				},
			},
		});
	}
	return packages;
}

export function installFamilies(models: ModelEnvironment, targets?: ReadonlySet<string>) {
	for (const pkg of familyPackages(targets)) models.installProcessor(pkg);
	for (const pkg of machinePackages(targets)) models.installProcessor(pkg);
}
