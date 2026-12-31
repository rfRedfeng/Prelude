import type { EnginePackage, ModelEnvironment } from '../sdk.ts';
import { installVariants, stm32Package, stm32Parts } from '../stm32/parts.ts';
import { F429 } from './chip.ts';
import { device, target } from './target.ts';

// DS8626 / DS9405. The same LQFP pad numbers are used on these two families.
const packages = {
	V: 'PE2 PE3 PE4 PE5 PE6 VBAT PC13 PC14 PC15 VSS VDD PH0 PH1 NRST PC0 PC1 '
		+ 'PC2 PC3 VDD VSSA VREF+ VDDA PA0 PA1 PA2 PA3 VSS VDD PA4 PA5 PA6 PA7 '
		+ 'PC4 PC5 PB0 PB1 PB2 PE7 PE8 PE9 PE10 PE11 PE12 PE13 PE14 PE15 PB10 PB11 '
		+ 'VCAP_1 VDD PB12 PB13 PB14 PB15 PD8 PD9 PD10 PD11 PD12 PD13 PD14 PD15 PC6 PC7 '
		+ 'PC8 PC9 PA8 PA9 PA10 PA11 PA12 PA13 VCAP_2 VSS VDD PA14 PA15 PC10 PC11 PC12 '
		+ 'PD0 PD1 PD2 PD3 PD4 PD5 PD6 PD7 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 PE0 PE1 VSS VDD',
	Z: 'PE2 PE3 PE4 PE5 PE6 VBAT PC13 PC14 PC15 PF0 PF1 PF2 PF3 PF4 PF5 VSS '
		+ 'VDD PF6 PF7 PF8 PF9 PF10 PH0 PH1 NRST PC0 PC1 PC2 PC3 VDD VSSA VREF+ '
		+ 'VDDA PA0 PA1 PA2 PA3 VSS VDD PA4 PA5 PA6 PA7 PC4 PC5 PB0 PB1 '
		+ 'PB2 PF11 PF12 VSS VDD PF13 PF14 PF15 PG0 PG1 PE7 PE8 PE9 VSS VDD PE10 '
		+ 'PE11 PE12 PE13 PE14 PE15 PB10 PB11 VCAP_1 VDD PB12 PB13 PB14 PB15 PD8 PD9 PD10 '
		+ 'PD11 PD12 PD13 VSS VDD PD14 PD15 PG2 PG3 PG4 PG5 PG6 PG7 PG8 VSS VDD '
		+ 'PC6 PC7 PC8 PC9 PA8 PA9 PA10 PA11 PA12 PA13 VCAP_2 VSS VDD PA14 PA15 PC10 '
		+ 'PC11 PC12 PD0 PD1 PD2 PD3 PD4 PD5 VSS VDD PD6 PD7 PG9 PG10 PG11 PG12 '
		+ 'PG13 PG14 VSS VDD PG15 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 PE0 PE1 PDR_ON VDD',
	I: device.pins.map(pin => pin.label).join(' '),
};

export function installF4Variants(env: ModelEnvironment, backend: EnginePackage) {
	const labels = new Map([[100, packages.V.split(' ')], [144, packages.Z.split(' ')], [176, packages.I.split(' ')]]);
	const variants = stm32Parts.filter(p => (p.family === 'F407' || p.family === 'F429') && p.mpn !== device.match.mpn)
		.map(p => stm32Package(device, target, p, labels.get(p.count)!));
	installVariants(env, variants, backend, 'stm32f4-density.wasm', async (wasm, image, spec) =>
		new F429(await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>), image, spec));
}
