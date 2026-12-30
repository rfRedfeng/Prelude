import type { ModelEnvironment, ProcessorPackage } from '../../sdk.ts';
import { legacyEnvironment } from '../../sdk.ts';
import { device, target } from '../target.ts';
import { installF103Variants } from './variants.ts';
import { halEngine } from './chip.ts';

export function hardware(debugging = false): ProcessorPackage {
	return {
		device,
		target: {
			...target, engine: halEngine.id,
			imageLabel: '导入主 Flash .bin',
			hint: 'STM32F103C8 · 0x08000000 主 Flash BIN ≤ 64 KiB · HSI 8 MHz · GPIO / I²C1 标准模式 · 功能计时。请核对编译目标，BIN 无法自动识别芯片型号',
		},
		backend: {
			api: 1, timing: 'functional', engine: halEngine, assets: ['stm32f103.wasm'],
			capabilities: ['gpio.input', 'gpio.push-pull', 'gpio.open-drain', 'gpio.pull', 'afio.i2c1', 'i2c1.master7.standard', 'irq.i2c1', 'systick',
				...(debugging ? ['debug.registers', 'debug.sram', 'debug.step'] : [])],
			limitations: ['每条指令一拍', '仅 HSI 8 MHz，无时钟分频', '未接入 DMA、嵌套中断、快速模式'],
		},
	};
}

export function installF103(env: ModelEnvironment = legacyEnvironment, debugging = false) {
	const pkg = hardware(debugging);
	env.installProcessor(pkg);
	installF103Variants(env, hardware());
	// For replacing a controller in an existing circuit. The actual LQFP48
	// profile above independently validates every power and boot strap.
	const roles = ['VDD', 'NRST', 'GND', 'EP', ...target.terminals.keys()];
	env.installProfile({
		...device, id: 'st.stm32f103c8.virtual.v1', driver: 'st.stm32f103c8.virtual',
		match: { manufacturer: device.match.manufacturer, mpn: 'STM32F103C8 · 虚拟转接', footprint: 'virtual' },
		pins: roles.map((role, n) => ({ number: String(n + 1), label: n ? role : '3V3', role })),
	}, {
		...pkg.target, power: [1, 2], ground: [3], optionalGround: [4], optional: ['EP'],
		supplyHint: '虚拟转接需将 VDD、NRST 直连 3V3，GND 和已接 EP 接地',
	});
}
