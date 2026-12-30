import type { ModelEnvironment } from '../sdk.ts';
import { legacyEnvironment } from '../sdk.ts';
import { device, target } from './target.ts';
import { f429Engine } from './chip.ts';

export function installF429({ installProcessor }: ModelEnvironment = legacyEnvironment) {
	installProcessor({
		device, target,
		backend: {
			api: 1, timing: 'functional', engine: f429Engine, assets: ['stm32f429.wasm'],
			capabilities: ['debug.registers', 'debug.sram', 'debug.step', 'svc', 'gpio.input', 'gpio.push-pull',
				'gpio.open-drain', 'gpio.pull', 'rcc.pll', 'irq.exti', 'systick', 'usart1', 'tim3.pwm', 'iwdg', 'rtc', 'adc1.temperature'],
			limitations: ['整数 Thumb 教学子集，无 FPU、CCM 和 DMA', '每条指令一拍，外部高速时钟设为 25 MHz',
				'仅覆盖课程使用的外设与复用路径，温度为模型输入，非样机测量'],
		},
	});
}
