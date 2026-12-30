import type { Component } from './board.ts';
import type { Choice } from './bindings.ts';
import { registry } from './registry.ts';

// Catalogue package pins are different from the logical module pins.
// Keep package knowledge out of the solver and of the inspector.
interface Package {
	mpn: string;
	model: string;
	pads?: Record<string, [string, string[]]>;
	unused?: string[];
}

const flash: Package = {
	mpn: 'W25Q32JVSSIQ', model: 'W25Q32JV',
	pads: {
		VDD: ['8', ['VCC', 'VDD']], GND: ['4', ['GND']],
		SCK: ['6', ['CLK', 'SCK']], MOSI: ['5', ['DI', 'IO0', 'DI(IO0)', 'MOSI']],
		MISO: ['2', ['DO', 'IO1', 'DO(IO1)', 'MISO']], CS: ['1', ['CS', 'CSN']],
		WP: ['3', ['WP', 'IO2', 'WP(IO2)']], HOLD: ['7', ['HOLD', 'IO3', 'HOLD(IO3)', 'HOLD OR RESET(IO3)']],
	},
};

const packages = new Map<string, Package>([
	['C117051', {
		mpn: 'DHT11', model: 'DHT11',
		pads: { VDD: ['1', ['VCC', 'VDD']], DATA: ['2', ['DATA', 'SDA']], GND: ['4', ['GND']] },
		unused: ['3'],
	}],
	['C82344', flash],
	['C179173', flash],
]);

const key = (label: string) => label.normalize('NFKC').toUpperCase().replace(/[\s#~!]/g, '').replace(/^\//, '');

// A legend only describes a pad already selected by package and number.
// Never infer a pin from a prefix such as PA1 (also matches PA10).
const legends: Record<string, string[]> = {
	PC13: ['PC13-TAMPER-RTC'],
	PC14: ['PC14-OSC32/IN', 'PC14-OSC32K_IN', 'PC14-OSC32_IN', 'PC14-OSC32_IN(PC14)'],
	PC15: ['PC15-OSC32/OUT', 'PC15-OSC32K_OUT', 'PC15-OSC32_OUT', 'PC15-OSC32_OUT(PC15)'],
	PD0: ['PD0 OSC_IN', 'PD0-OSC_IN', 'PD0/OSC/IN', 'PD0/OSC_IN'],
	PD1: ['PD1 OSC_OUT', 'PD1-OSC_OUT', 'PD1/OSC/OUT', 'PD1/OSC_OUT'],
	PA0: ['PA0-WKUP', 'PA0-WKUP(PA0)', 'PA0_WKUPUSART2_CTSADC12_IN0TIM2_CH1_ETR'],
	VSSA: ['VSS_A'],
	VDDA: ['VDD_A'],
	PA1: ['PA1USART2_RTSADC12_IN1TIM2_CH2'],
	PA2: ['PA2USART2_TXADC12_IN2TIM2_CH3'],
	PA3: ['PA3USART2_RXADC12_IN3TIM2_CH4'],
	PA4: ['PA4SPI1_NSSUSART2_CKADC12_IN4'],
	PA5: ['PA5SPI1_SCKADC12_IN5'],
	PA6: ['PA6SPI1_MISOADC12_IN6TIM3_CH1'],
	PA7: ['PA7SPI1_MOSIADC12_IN7TIM3_CH2'],
	PB0: ['PB0ADC12_IN8TIM3_CH3'],
	PB1: ['PB1ADC12_IN9TIM3_CH4'],
	PB2: ['PB2-BOOT1(PB2)', 'PB2BOOT1'],
	PB10: ['PB10I2C2_SCLUSART3_TX'],
	PB11: ['PB11I2C2_SDAUSART3_RX-'],
	PB12: ['PB12SPI2_NSSI2C2_SMBAUSART3_CKTIM1_BKIN'],
	PB13: ['PB13SPI2_SCKUSART3_CTSTIM1_CH1N'],
	PB14: ['PB14SPI2_MISOUSART3_RTSTIM1_CH2N'],
	PB15: ['PB15SPI2_MOSITIM1_CH3N'],
	PA8: ['PA8USART1_CKTIM1_CH1MCO'],
	PA9: ['PA9USART1_TXTIM1_CH2'],
	PA10: ['PA10USART1_RXTIM1_CH3'],
	PA11: ['PA11USART1_CTSCAN_RXTIM1_CH4USBDM'],
	PA12: ['PA12USART1_RTSCAN_TXTIM1_ETRUSBDP'],
	PA13: ['PA13(JTMS-SWDIO)', 'PA13JTMSSWDIO'],
	PA14: ['PA14(JTCK-SWCLK)', 'PA14JTCKSWCLK'],
	PA15: ['PA15(JTDI)', 'PA15JTDI'],
	PB3: ['PB3(JTDO/TRACESWO)', 'PB3(JTDOTRACESWO)', 'PB3JTDO'],
	PB4: ['PB4(NJTRST)', 'PB4NJTRST'],
	PB5: ['PB5I2C1_SMBA'],
	PB6: ['PB6I2C1_SCLTIM4_CH1'],
	PB7: ['PB7I2C1_SDATIM4_CH2'],
	PB8: ['PB8TIM4_CH3'],
	PB9: ['PB9TIM4_CH4'],
	PH0: ['PH0-OSC_IN(PH0)'],
	PH1: ['PH1-OSC_OUT(PH1)'],
};

function processorPackage(code: string, mpn: string): Package | undefined {
	const matches = registry.entries('device').filter(([, d]) =>
		d.category === 'mcu' && d.match.manufacturer === 'STMicroelectronics' && d.match.lcsc
		&& (d.match.lcsc === code || d.match.mpn === mpn));
	if (!matches.length) return;
	const { match } = matches[0][1];
	if (matches.length !== 1 || (code && code !== match.lcsc))
		throw Error(`${code} 与型号 ${mpn} 不一致，请手动核对`);
	return { mpn: match.mpn, model: match.mpn };
}

export function catalogueBinding(component: Component): Choice | undefined {
	const mpn = component.props['Manufacturer Part']?.trim().toUpperCase() ?? '';
	const code = component.props['Supplier Part']?.trim().toUpperCase() ?? '';
	const processor = processorPackage(code, mpn);
	const entry = processor ?? packages.get(code);
	if (!entry)
		return;
	if (mpn && mpn !== entry.mpn)
		throw new Error(`${code} 与型号 ${mpn} 不一致，请手动核对`);
	const matches = registry.entries('device').filter(([, spec]) => spec.match.mpn === entry.model);
	if (matches.length !== 1)
		throw new Error(`${code} 对应的模型未安装或不唯一`);
	const [profile, spec] = matches[0];
	if (processor) {
		const maker = component.props.Manufacturer?.split('(')[0].trim().toUpperCase();
		const pkg = component.props.FootprintName?.trim().toUpperCase();
		if ((maker && !['ST', 'STMICROELECTRONICS', '意法半导体'].includes(maker))
			|| (pkg && pkg.replace(/^LQFP-/, 'LQFP').split(/[_ ,]/)[0] !== spec.match.footprint))
			throw Error('封装或制造商与注册型号冲突，请手动核对');
	}
	const actual = new Map(Object.values(component.pinInfoMap).map(p => [String(p.number), p]));
	const pins: Record<string, string> = {};
	for (const pin of spec.pins) {
		const [number, labels] = entry.pads?.[pin.role] ?? [pin.number, [pin.label, pin.role]];
		const pad = actual.get(number);
		const allowed = processor ? [pin.label, ...(legends[pin.label] ?? [])] : labels;
		const supply = processor && /^(VDD|VSS)$/.test(pin.label) && pad
			&& key(pad.name).replace(/_([1-9]|1[0-5])$/, '') === pin.label;
		if (!pad || (pin.label === 'NC' && pad.net) || (!supply && !allowed.some(name => key(name) === key(pad.name))))
			throw new Error(`${code} 第 ${number} 脚与 ${pin.label} 不符，请手动核对`);
		pins[pin.number] = number;
		actual.delete(number);
	}
	for (const [number, pin] of actual) {
		if (!entry.unused?.includes(number) || pin.net || key(pin.name) !== 'NC')
			throw new Error(`${code} 第 ${number} 脚未建模或已接线`);
	}
	return { profile, pins };
}
