import type { ModelEnvironment, ProcessorPackage } from '../../sdk.ts';
import { installVariants, stm32Package, stm32Parts } from '../../stm32/parts.ts';
import { F103 } from './chip.ts';

// DS5319 and DS5792. OSC_IN/OUT are dedicated on the V and Z packages.
const packages = {
	R: 'VBAT PC13 PC14 PC15 PD0 PD1 NRST PC0 PC1 PC2 PC3 VSSA VDDA PA0 PA1 PA2 '
		+ 'PA3 VSS VDD PA4 PA5 PA6 PA7 PC4 PC5 PB0 PB1 PB2 PB10 PB11 VSS VDD '
		+ 'PB12 PB13 PB14 PB15 PC6 PC7 PC8 PC9 PA8 PA9 PA10 PA11 PA12 PA13 VSS VDD '
		+ 'PA14 PA15 PC10 PC11 PC12 PD2 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 VSS VDD',
	V: 'PE2 PE3 PE4 PE5 PE6 VBAT PC13 PC14 PC15 VSS VDD OSC_IN OSC_OUT NRST PC0 PC1 '
		+ 'PC2 PC3 VSSA VREF- VREF+ VDDA PA0 PA1 PA2 PA3 VSS VDD PA4 PA5 PA6 PA7 '
		+ 'PC4 PC5 PB0 PB1 PB2 PE7 PE8 PE9 PE10 PE11 PE12 PE13 PE14 PE15 PB10 PB11 '
		+ 'VSS VDD PB12 PB13 PB14 PB15 PD8 PD9 PD10 PD11 PD12 PD13 PD14 PD15 PC6 PC7 '
		+ 'PC8 PC9 PA8 PA9 PA10 PA11 PA12 PA13 NC VSS VDD PA14 PA15 PC10 PC11 PC12 '
		+ 'PD0 PD1 PD2 PD3 PD4 PD5 PD6 PD7 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 PE0 PE1 VSS VDD',
	Z: 'PE2 PE3 PE4 PE5 PE6 VBAT PC13 PC14 PC15 PF0 PF1 PF2 PF3 PF4 PF5 VSS '
		+ 'VDD PF6 PF7 PF8 PF9 PF10 OSC_IN OSC_OUT NRST PC0 PC1 PC2 PC3 VSSA VREF- VREF+ '
		+ 'VDDA PA0 PA1 PA2 PA3 VSS VDD PA4 PA5 PA6 PA7 PC4 PC5 PB0 PB1 '
		+ 'PB2 PF11 PF12 VSS VDD PF13 PF14 PF15 PG0 PG1 PE7 PE8 PE9 VSS VDD PE10 '
		+ 'PE11 PE12 PE13 PE14 PE15 PB10 PB11 VSS VDD PB12 PB13 PB14 PB15 PD8 PD9 PD10 '
		+ 'PD11 PD12 PD13 VSS VDD PD14 PD15 PG2 PG3 PG4 PG5 PG6 PG7 PG8 VSS VDD '
		+ 'PC6 PC7 PC8 PC9 PA8 PA9 PA10 PA11 PA12 PA13 NC VSS VDD PA14 PA15 PC10 '
		+ 'PC11 PC12 PD0 PD1 PD2 PD3 PD4 PD5 VSS VDD PD6 PD7 PG9 PG10 PG11 PG12 '
		+ 'PG13 PG14 VSS VDD PG15 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 PE0 PE1 VSS VDD',
};

export function installF103Variants(env: ModelEnvironment, pkg: ProcessorPackage) {
	const labels = new Map<number, string[]>([[48, pkg.device.pins.map(pin => pin.label)],
		[64, packages.R.split(' ')], [100, packages.V.split(' ')], [144, packages.Z.split(' ')]]);
	const variants = stm32Parts.filter(p => p.family === 'F103' && p.mpn !== pkg.device.match.mpn)
		.map(p => stm32Package(pkg.device, pkg.target, p, labels.get(p.count)!));
	installVariants(env, variants, pkg.backend, 'stm32f1-density.wasm', F103.create);
}
