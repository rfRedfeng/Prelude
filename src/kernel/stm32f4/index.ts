import { installF4Variants } from './variants.ts';
import type { ModelEnvironment, EnginePackage } from '../sdk.ts';
import { legacyEnvironment } from '../sdk.ts';
import { device, target } from './target.ts';
import { f429Engine } from './chip.ts';

export const moduleId = 'st.stm32f429ig.virtual.v1';

export function installF429(env: ModelEnvironment = legacyEnvironment) {
	const backend: EnginePackage = {
		api: 1, timing: 'functional', engine: f429Engine, assets: ['stm32f429.wasm'],
		capabilities: ['debug.registers', 'debug.sram', 'debug.step', 'svc', 'gpio.input', 'gpio.push-pull',
			'gpio.open-drain', 'gpio.pull', 'rcc.pll', 'irq.exti', 'systick', 'usart1', 'tim3.pwm', 'iwdg', 'rtc', 'adc1.temperature', 'adc1.external', 'pid.mailbox.v1'],
		limitations: ['整数 Thumb 教学子集，无 FPU、CCM 和 DMA', '每条指令一拍，外部高速时钟设为 25 MHz',
			'ADC1 外部通道 0～15，单通道软件触发，统一以实际 VDD 为参考'],
	};
	env.installProcessor({ device, target, backend });
	installF4Variants(env, backend);
	const roles = ['VDD', 'NRST', 'GND', ...target.terminals.keys()];
	env.installProfile({
		...device, id: moduleId, driver: moduleId,
		match: { manufacturer: device.match.manufacturer, mpn: 'STM32F429IG · 虚拟转接', footprint: 'virtual' },
		pins: roles.map((role, index) => ({ role, label: role, number: String(index + 1) })),
	}, {
		...target, power: [1, 2], ground: [3],
		supplyHint: '虚拟转接需将 VDD、NRST 接 3V3，GND 接地',
	});
}
