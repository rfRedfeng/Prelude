import type { ProcessorPackage } from '../sdk.ts';
import { device, target } from './target.ts';
import { stm32Engine } from './engine.ts';

export function stm32f103(instantiate: Parameters<typeof stm32Engine>[0]): ProcessorPackage {
	return {
		device, target,
		backend: {
			api: 1,
			engine: stm32Engine(instantiate),
			assets: ['stm32f1.wasm'],
			timing: 'functional',
			capabilities: ['gpio.input', 'gpio.push-pull', 'gpio.open-drain', 'gpio.pull', 'i2c.software'],
			limitations: ['HSI 固定调度频率，每条指令记一拍', '只验证 GPIO 轮询固件', '未接入硬件 I²C、复用、时钟切换和中断'],
		},
	};
}
