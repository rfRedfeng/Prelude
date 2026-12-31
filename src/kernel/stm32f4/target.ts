import { stm32Firmware } from '../stm32/image.ts';
import { stm32Parts } from '../stm32/parts.ts';
import type { Target, Definition } from '../sdk.ts';

// STM32F429IGT6, DS9405 LQFP176. Repeated supply pads remain independently checkable.
const roles = [
	'PE2 PE3 PE4 PE5 PE6 VBAT PI8 PC13 PC14 PC15 PI9 PI10 PI11 GND VDD PF0',
	'PF1 PF2 PF3 PF4 PF5 VSS2 VDD2 PF6 PF7 PF8 PF9 PF10 PH0 PH1 NRST PC0',
	'PC1 PC2 PC3 VDD3 VSSA VREFP VDDA PA0 PA1 PA2 PH2 PH3 PH4 PH5 PA3 BYPASS_REG',
	'VDD4 PA4 PA5 PA6 PA7 PC4 PC5 PB0 PB1 PB2 PF11 PF12 VSS3 VDD5 PF13 PF14',
	'PF15 PG0 PG1 PE7 PE8 PE9 VSS4 VDD6 PE10 PE11 PE12 PE13 PE14 PE15 PB10 PB11',
	'VCAP_1 VDD7 PH6 PH7 PH8 PH9 PH10 PH11 PH12 VSS5 VDD8 PB12 PB13 PB14 PB15 PD8',
	'PD9 PD10 PD11 PD12 PD13 VSS6 VDD9 PD14 PD15 PG2 PG3 PG4 PG5 PG6 PG7 PG8',
	'VSS7 VDD10 PC6 PC7 PC8 PC9 PA8 PA9 PA10 PA11 PA12 PA13 VCAP_2 VSS8 VDD11 PH13',
	'PH14 PH15 PI0 PI1 PI2 PI3 VSS9 VDD12 PA14 PA15 PC10 PC11 PC12 PD0 PD1 PD2',
	'PD3 PD4 PD5 VSS10 VDD13 PD6 PD7 PG9 PG10 PG11 PG12 PG13 PG14 VSS11 VDD14 PG15',
	'PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 PE0 PE1 PDR_ON VDD15 PI4 PI5 PI6 PI7',
].join(' ').split(' ');
const part = stm32Parts.find(p => p.part === 'F429IG')!;
const pins = (pattern: RegExp) => roles.flatMap((name, i) => pattern.test(name) ? [i + 1] : []);

export const device: Definition = {
	$schema: '../../sensor-sdk/sensor.schema.json',
	id: 'st.stm32f429igt6.lqfp176.v1',
	version: 1,
	category: 'mcu',
	driver: 'st.stm32f429igt6.pins',
	match: { manufacturer: 'STMicroelectronics', mpn: part.mpn, lcsc: part.lcsc, footprint: 'LQFP176' },
	pins: roles.map((role, i) => ({
		role, number: String(i + 1),
		label: role === 'GND' ? 'VSS' : role === 'VREFP' ? 'VREF+' : role.replace(/^(VDD|VSS)[0-9]+$/, '$1'),
	})),
	bus: { kind: 'pins' },
	inputs: [],
};

export const target: Target = {
	id: 'stm32f429ig',
	label: 'STM32F429IGT6',
	architecture: 'ARM Cortex-M4',
	engine: 'stm32f4.course',
	terminals: new Map(roles.filter(r => /^P[A-I][0-9]+$/.test(r)).map(r =>
		[r, (r.charCodeAt(1) - 65) * 16 + Number(r.slice(2))])),
	power: pins(/^(VDD[0-9]*|VBAT|NRST|VDDA|VREFP|PDR_ON)$/),
	ground: pins(/^(VSS[0-9]*|VSSA|GND|BOOT0|BYPASS_REG)$/),
	...stm32Firmware(),
	hint: 'STM32F429IG · 0x08000000 主 Flash ≤ 1 MiB · 整数指令子集 · HSE 25 MHz。请自行核对编译目标',
	limit: part.flashKiB * 1024, sramBytes: part.ramKiB * 1024,
	supplyHint: '教学接线要求 VDD、VBAT、NRST、VDDA、VREF+、PDR_ON 直连 3V3，VSS、VSSA、BOOT0、BYPASS_REG 接地',
	inspect(bytes) {
		if (bytes.length < 10 || bytes.length > part.flashKiB * 1024) throw Error('STM32F429IG 镜像长度无效');
		const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const sp = v.getUint32(0, true);
		const pc = v.getUint32(4, true);
		const offset = (pc & ~1) - 0x08000000;
		if (sp <= 0x20000000 || sp > 0x20000000 + part.ramKiB * 1024 || (sp & 7)) throw Error('初始栈顶不在 192 KiB 主 SRAM 或未对齐');
		if (!(pc & 1) || offset < 8 || offset + 2 > bytes.length ||
			(v.getUint16(offset, true) >= 0xe800 && offset + 4 > bytes.length))
			throw Error('复位向量不指向镜像内 Thumb 代码');
	},
};
