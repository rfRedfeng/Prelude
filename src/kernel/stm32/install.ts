import type { ModelEnvironment } from '../sdk.ts';
import { installF103 } from '../stm32f1/hal/index.ts';
import { installF429 } from '../stm32f4/index.ts';
import { i2cErrorIrq } from '../stm32f1/hal/chip.ts';
import { stm32Parts } from './parts.ts';

// Both hosts assemble the same packages. A build can omit a whole backend,
// but can never advertise a physical part without its exact target.
export function installSTM32(env: ModelEnvironment, { f1 = true, f4 = true, debugging = false } = {}) {
	if (f1) installF103(env, debugging);
	if (f4) installF429(env);
	const errorInterrupts = new Map<string, number[]>();
	const devices = env.registry.entries('device');
	for (const part of stm32Parts) {
		if (!(part.family === 'F103' ? f1 : f4)) continue;
		const found = devices.filter(([, d]) => d.match.lcsc === part.lcsc || d.match.mpn === part.mpn);
		if (found.length !== 1) throw Error(part.mpn + ' 缺少型号或重复登记');
		const [id, { match, pins }] = found[0];
		const target = env.targets.get(id);
		if (match.mpn !== part.mpn || match.lcsc !== part.lcsc || match.footprint !== 'LQFP' + part.count
			|| pins.length !== part.count || target.id !== 'stm32' + part.part.toLowerCase()
			|| target.limit !== part.flashKiB * 1024 || target.sramBytes !== part.ramKiB * 1024)
			throw Error(part.mpn + ' 封装、容量或固件目标不一致');
		env.processors.get(target.engine, target.id);
		if (part.family === 'F103') errorInterrupts.set(target.engine, [i2cErrorIrq]);
	}
	return { errorInterrupts };
}
