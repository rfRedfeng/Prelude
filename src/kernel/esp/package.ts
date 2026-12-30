import type { ProcessorEngine, ProcessorPackage, Target } from '../../core/contracts/index.ts';
import type { ModelEnvironment } from '../../core/registry/index.ts';
import type { EspChip } from './c3-image.ts';
import { checkImage, maxImage } from './c3-image.ts';
import { EspProcessor } from './c3.ts';
import { c3Module, gpioTerminals, s3Adapter } from './profiles.ts';

export { c3Module, s3Adapter };

function targetFor(chip: EspChip, engine: string): Target {
	const s3 = chip === 'S3';
	return {
		id: s3 ? 'esp32s3' : 'esp32c3',
		label: 'ESP32-' + chip,
		architecture: s3 ? 'Xtensa LX7' : 'RV32IMC',
		terminals: gpioTerminals(s3 ? s3Adapter : c3Module),
		extensions: ['.bin'],
		limit: maxImage,
		hint: s3 ? 'ESP32-S3 · Xtensa LX7 · 从地址 0 启动的合并 .bin · 最大 16 MiB' : 'ESP32-C3 · 从地址 0 启动的合并 .bin · 最大 16 MiB',
		power: [1, 2],
		ground: s3 ? [3] : [9, 19],
		optionalGround: s3 ? [4] : undefined,
		optional: s3 ? ['EP'] : ['RXD', 'TXD'],
		inspect: image => checkImage(image, chip),
		engine,
	};
}

function engineFor(id: string, chips: readonly EspChip[]): ProcessorEngine {
	const supported = new Map(chips.map(chip => ['esp32' + chip.toLowerCase(), chip]));
	return {
		id,
		supports: target => supported.has(target),
		async boot(target, image, asset) {
			const chip = supported.get(target);
			if (!chip) throw Error('引擎不支持 ' + target);
			const file = chip.toLowerCase();
			return EspProcessor.boot(chip, await asset(file + '.wasm'), await asset(file + '.rom'), image);
		},
	};
}

export function espPackage(chip: EspChip): ProcessorPackage {
	const id = chip === 'C3' ? 'esp32sim' : 'esp32sim.s3';
	const file = chip.toLowerCase();
	return {
		device: chip === 'C3' ? c3Module : s3Adapter,
		target: targetFor(chip, id),
		backend: {
			api: 1, timing: 'functional', engine: engineFor(id, [chip]),
			assets: [file + '.wasm', file + '.rom'],
			capabilities: ['gpio.input', 'gpio.push-pull', 'gpio.pull', 'i2c0.master', 'uart1.8n1'],
			limitations: ['功能计时，主控须同频', '仅硬件 I²C0', 'UART1 仅支持非反相、无回环的 8N1 格式'],
		},
	};
}

export function installEsp(models: ModelEnvironment) {
	models.installProcessor(espPackage('C3'));
	models.installProcessor(espPackage('S3'));
}

// Legacy hosts register their existing board definitions and drivers separately.
// Keep their shared engine ID for previously bound controller profiles.
export function installEspTargets(models: ModelEnvironment, includeS3: boolean) {
	const id = 'esp32sim';
	models.processors.register(engineFor(id, includeS3 ? ['C3', 'S3'] : ['C3']));
	models.targets.register(c3Module.id, targetFor('C3', id));
	if (includeS3) models.targets.register(s3Adapter.id, targetFor('S3', id));
}
