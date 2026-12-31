import { stm32Firmware } from '../stm32/image.ts';
import { stm32Parts } from '../stm32/parts.ts';
import type { Target, Definition } from '../sdk.ts';

const roles = [
	'VBAT PC13 PC14 PC15 PD0 PD1 NRST VSSA VDDA PA0 PA1 PA2',
	'PA3 PA4 PA5 PA6 PA7 PB0 PB1 PB2 PB10 PB11 GND VDD',
	'PB12 PB13 PB14 PB15 PA8 PA9 PA10 PA11 PA12 PA13 VSS2 VDD2',
	'PA14 PA15 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 VSS3 VDD3',
].join(' ').split(' ');

const part = stm32Parts.find(p => p.part === 'F103C8')!;
export const device: Definition = {
	$schema: '../../sensor-sdk/sensor.schema.json',
	id: 'st.stm32f103c8t6.lqfp48.v1',
	version: 1,
	category: 'mcu',
	driver: 'st.stm32f103c8t6.pins',
	match: { manufacturer: 'STMicroelectronics', mpn: part.mpn, lcsc: part.lcsc, footprint: 'LQFP48' },
	pins: roles.map((role, i) => ({
		role, number: String(i + 1),
		label: role === 'GND' ? 'VSS' : role.replace(/^(VDD|VSS)[23]$/, '$1'),
	})),
	bus: { kind: 'pins' },
	inputs: [],
};

export const FLASH = 0x08000000;

// This model only executes loaded main Flash. Thumb prefixes 11101, 11110
// and 11111 require a second halfword. An in-range first byte isn't enough.
export function hasInstruction(image: DataView, pc: number) {
	const offset = (pc & ~1) - FLASH;
	if (offset < 8 || offset + 2 > image.byteLength) return false;
	return image.getUint16(offset, true) < 0xe800 || offset + 4 <= image.byteLength;
}

export const target: Target = {
	id: 'stm32f103c8',
	label: 'STM32F103C8T6',
	architecture: 'ARM Cortex-M3',
	engine: 'stm32f1-emu.gpio',
	terminals: new Map(roles.filter(r => /^P[A-D]\d+$/.test(r)).map(r =>
		[r, (r.charCodeAt(1) - 65) * 16 + Number(r.slice(2))])),
	// The fixture straps VBAT, NRST and BOOT0. No oscillator or reset model.
	power: [1, 7, 9, 24, 36, 48],
	ground: [8, 23, 35, 44, 47],
	...stm32Firmware(),
	hint: 'STM32F103C8 · 主 Flash 0x08000000 · 64 KiB · HSI / GPIO 实验',
	limit: part.flashKiB * 1024, sramBytes: part.ramKiB * 1024,
	supplyHint: '实验要求 VBAT、NRST、VDDA、各 VDD 直连 3V3，BOOT0、VSSA、各 VSS 接地',
	inspect(bytes) {
		if (bytes.length < 10 || bytes.length > part.flashKiB * 1024)
			throw Error('STM32F103C8 镜像长度无效');
		const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const sp = v.getUint32(0, true);
		const pc = v.getUint32(4, true);
		if (sp <= 0x20000000 || sp > 0x20000000 + part.ramKiB * 1024 || (sp & 7))
			throw Error('初始栈顶不在 20 KiB SRAM 或未对齐');
		if (!(pc & 1) || !hasInstruction(v, pc))
			throw Error('复位向量不指向镜像内 Thumb 代码');
	},
};
