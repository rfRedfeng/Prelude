import type { Definition, EnginePackage, ModelEnvironment, Target, TimedChip } from './sdk.ts';

// The sole part list for EDA, CLI and tests. Values refer to LQFP T6 and
// contiguous main SRAM only (not CCM, backup RAM or any external memory).
// ST DS5319, DS5792, DS8626 and DS9405. Keep catalogue spelling in the host.
const parts: [part: string, lcsc: string, count: number, flashKiB: number, ramKiB: number][] = [
	['F103C8', 'C8734', 48, 64, 20],
	['F103CB', 'C8304', 48, 128, 20],
	['F103R8', 'C46034', 64, 64, 20],
	['F103RB', 'C8735', 64, 128, 20],
	['F103RC', 'C8323', 64, 256, 48],
	['F103RD', 'C88435', 64, 384, 64],
	['F103RE', 'C8322', 64, 512, 64],
	['F103V8', 'C2685653', 100, 64, 20],
	['F103VB', 'C8314', 100, 128, 20],
	['F103VC', 'C8313', 100, 256, 48],
	['F103VD', 'C41527', 100, 384, 64],
	['F103VE', 'C8308', 100, 512, 64],
	['F103ZC', 'C88442', 144, 256, 48],
	['F103ZD', 'C8302', 144, 384, 64],
	['F103ZE', 'C8287', 144, 512, 64],
	['F407VE', 'C28730', 100, 512, 128],
	['F407VG', 'C12345', 100, 1024, 128],
	['F407ZE', 'C36869', 144, 512, 128],
	['F407ZG', 'C19156', 144, 1024, 128],
	['F407IE', 'C96313', 176, 512, 128],
	['F407IG', 'C33993', 176, 1024, 128],
	['F429VE', 'C95447', 100, 512, 192],
	['F429VG', 'C95448', 100, 1024, 192],
	['F429VI', 'C92002', 100, 2048, 192],
	['F429ZE', 'C84456', 144, 512, 192],
	['F429ZG', 'C46525', 144, 1024, 192],
	['F429ZI', 'C84808', 144, 2048, 192],
	['F429IE', 'C95449', 176, 512, 192],
	['F429IG', 'C54328', 176, 1024, 192],
	['F429II', 'C75389', 176, 2048, 192],
];

const seen = new Set<string>();
export const stm32Parts = Object.freeze(parts.map(([part, lcsc, count, flashKiB, ramKiB]) => {
	if (seen.has(part) || seen.has(lcsc) || !/^C[0-9]+$/.test(lcsc) || !/^F(103|407|429)[CRVZI][8BCDEGI]$/.test(part)
		|| ![count, flashKiB, ramKiB].every(n => Number.isSafeInteger(n) && n > 0))
		throw Error('STM32 型号、料号或容量无效或重复 ' + part);
	seen.add(part);
	seen.add(lcsc);
	return Object.freeze({
		part, lcsc, count, flashKiB, ramKiB, family: part.slice(0, 4), mpn: 'STM32' + part + 'T6',
	});
}));
type Part = typeof stm32Parts[number];

// Package order is physical, GPIO identity is the silicon port and bit.
// The assembler and the editor consume the same immutable package descriptions.
export interface Density {
	target: Target;
	sram: number;
	family: string;
}

export interface Variant extends Density {
	device: Definition;
}

export function stm32Package(base: Definition, cpu: Target, spec: Part, labels: string[]): Variant {
	const { part, lcsc, count: padCount, flashKiB, ramKiB } = spec;
	if (labels.length !== padCount) throw Error(part + ' 封装脚数错误');
	const name = 'STM32' + part;
	const id = name.toLowerCase();
	const footprint = 'LQFP' + labels.length;
	const profile = 'st.' + id + 't6.' + footprint.toLowerCase();
	const count = { VSS: 0, VDD: 0 };
	const pins = labels.map((label, i) => {
		let role = label;
		if (label === 'VSS' || label === 'VDD') {
			const index = ++count[label];
			role = index === 1 ? (label === 'VSS' ? 'GND' : label) : label + index;
		}
		if (label === 'VREF+') role = 'VREFP';
		if (label === 'VREF-') role = 'VREFM';
		return { role, label, number: String(i + 1) };
	});
	const device: Definition = {
		...base, id: profile + '.v1', driver: profile + '.pins', pins,
		match: { manufacturer: base.match.manufacturer, mpn: spec.mpn, lcsc, footprint },
	};
	const numbers = (pattern: RegExp) => pins.flatMap((p, i) => pattern.test(p.label) ? [i + 1] : []);
	const limit = flashKiB * 1024;
	const sram = ramKiB * 1024;
	const target: Target = {
		...cpu, id, label: device.match.mpn, limit, sramBytes: sram, engine: cpu.engine + '.density',
		terminals: new Map(pins.filter(p => /^P[A-I]\d+$/.test(p.role)).map(({role}) =>
			[role, 16 * (role.charCodeAt(1) - 65) + Number(role.slice(2))])),
		power: numbers(/^(VDD|VBAT|NRST|VDDA|VREF\+|PDR_ON)$/),
		ground: numbers(/^(VSS|VSSA|VREF-|BOOT0|BYPASS_REG)$/),
		supplyHint: '教学接线中各 VDD、VBAT、NRST、VDDA、VREF+、PDR_ON 接 3V3，VSS、VSSA、VREF-、BOOT0、BYPASS_REG 接地。仅核对封装上存在的脚',
		hint: name + ' · 0x08000000 主 Flash BIN ≤ ' + flashKiB + ' KiB · 主 SRAM ' + ramKiB
			+ ' KiB · ' + (spec.family === 'F103' ? 'HSI 8 MHz，GPIO / I²C1 教学子集' : '整数教学子集，HSE 25 MHz，无 FPU 和 CCM'),
		inspect(bytes) {
			if (bytes.length < 10 || bytes.length > limit) throw Error(name + ' 镜像长度无效');
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			const sp = view.getUint32(0, true), pc = view.getUint32(4, true);
			const offset = (pc & ~1) - 0x08000000;
			if (sp <= 0x20000000 || sp > 0x20000000 + sram || sp & 7)
				throw Error(name + ' 栈顶不在 ' + ramKiB + ' KiB 主 SRAM 或未对齐');
			if (!(pc & 1) || offset < 8 || offset + 2 > bytes.length ||
				(view.getUint16(offset, true) >= 0xe800 && offset + 4 > bytes.length))
				throw Error(name + ' 复位向量不指向镜像内 Thumb 代码');
		},
	};
	return { device, target, sram, family: spec.family };
}

// Keep historical single-density images usable without the new Wasm asset.
export function installVariants(env: ModelEnvironment, variants: Variant[], backend: EnginePackage, file: string,
	create: (wasm: Uint8Array, image: Uint8Array, spec: Density) => Promise<TimedChip>) {
	const byId = new Map(variants.map(v => [v.target.id, v]));
	if (!variants.length || variants.length !== byId.size || variants.some(v => v.target.engine !== backend.engine.id + '.density'))
		throw Error('STM32 引擎与型号表不匹配');
	const [first, ...rest] = variants;
	env.installProcessor({
		device: first.device, target: first.target,
		backend: {
			...backend, assets: [file],
			engine: {
				id: first.target.engine,
				supports: id => byId.has(id),
				async boot(id, image, read) {
					const spec = byId.get(id);
					if (!spec) throw Error('未注册的 STM32 型号');
					return create(await read(file), image, spec);
				},
			},
		},
	});
	for (const { device, target } of rest) env.installProfile(device, target);
}
