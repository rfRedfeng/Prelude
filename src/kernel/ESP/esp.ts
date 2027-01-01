import { PeripheralWires, type WireExports } from './wire.ts';
import { SpiMaster } from './spi.ts';
import type { TimedChip } from '../port.ts';
import type { EspDebugExports } from './debug.ts';
import { espDebug } from './debug.ts';
import { checkSegment, defaultTable, maxImage, readPartitions } from './c3-image.ts';
import { event } from '../port.ts';
import models from './esp.json' with { type: 'json' };

export const espModels = models;
// Keep virtual terminal numbers 5–7 stable for existing diagrams.
// ESP-IDF components/soc/<target>/include/soc/soc_caps.h, SOC_GPIO_VALID_GPIO_MASK.
export function espPins(model: Model): number[] {
	const holes: number[] = model.holes;
	const original = [2, 4, 5];
	return original.concat(Array.from({ length: model.pinCount }, (_, i) => i)
		.filter(i => !original.includes(i) && !holes.includes(i)));
}
type Model = typeof models[number];
interface Cpu extends EspDebugExports, Partial<WireExports> {
	memory: WebAssembly.Memory;
	buffer(n: number): number;
	load(mb: number): number;
	now(): number;
	clock_hz(): number;
	run(t: number): number;
	console(): number;
	input(pin: number, high: number): void;
	pad(pin: number): number;
	levels(bank: number): number;
}

// Additional models take merged flash only. The ROM, bootloader offset,
// header chip ID and every populated app must all belong to the same SoC.
function checkImage(model: Model, bytes: Uint8Array, app = false) {
	checkSegment(bytes, model, app);
	if (!model.revision) return;
	// ESP32-P4 targets have the same chip ID. Both the bootloader and every
	// application must admit the wafer revision exposed by the selected SoC.
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const min = header.getUint16(15, true);
	const max = header.getUint16(17, true);
	if (model.revision < min || (max && model.revision > max))
		throw Error(model.name + ' 硅版本与' + (app ? '应用程序' : '引导程序') + '不匹配，请核对 ESP32-P4 的最低芯片版本');
}

export function inspectEsp(model: Model, image: Uint8Array) {
	if (image.length > maxImage || image.length < defaultTable + 0x1000)
		throw Error(model.name + ' 需要从地址 0 开始的合并 BIN');
	checkImage(model, image.subarray(model.boot, defaultTable));
	let apps = 0;
	for (const p of readPartitions(image.subarray(defaultTable), defaultTable)) {
		if (!p.app || p.offset >= image.length || image[p.offset] === 0xff) continue;
		checkImage(model, image.subarray(p.offset, p.offset + p.size), true);
		apps++;
	}
	if (!apps) throw Error('找不到可加载的应用分区');
}

export async function bootEsp(model: Model, wasm: Uint8Array, rom: Uint8Array, image: Uint8Array): Promise<TimedChip> {
	inspectEsp(model, image);
	const module = await WebAssembly.compile(Uint8Array.from(wasm));
	return start(model, module, rom, image);
}

function start(model: Model, module: WebAssembly.Module, rom: Uint8Array, image: Uint8Array): TimedChip {
	const imports = { env: { host_jit_compile: () => 0, host_jit_release: () => undefined } };
	const instance = new WebAssembly.Instance(module, imports);
	let core: Cpu | undefined = instance.exports as unknown as Cpu;
	const active = () => {
		if (!core) throw Error('ESP 实例已释放');
		return core;
	};
	// The same value drives host deadlines, the debugger and this upstream SoC.
	const mhz = core.clock_hz() / 1_000_000;
	if (mhz !== model.mhz) throw Error(model.name + ' 内核时钟与目标配置不一致');
	const decoder = new TextDecoder();
	function take(size: number) {
		const cpu = active();
		return decoder.decode(new Uint8Array(cpu.memory.buffer, cpu.buffer(0), size), { stream: true });
	}
	const capacity = Math.max(2, 2 ** (image[model.boot + 3] >> 4), 2 ** Math.ceil(Math.log2(image.length / 1048576)));
	if (capacity > 16) throw Error('ESP 镜像要求超过 16 MiB Flash');
	for (const [bytes, mb] of [[rom, capacity], [image, 0]] as const) {
		const ptr = core.buffer(bytes.length);
		new Uint8Array(core.memory.buffer, ptr, bytes.length).set(bytes);
		const error = core.load(mb);
		if (error) throw Error(take(error));
	}
	const base = parseInt(model.base, 16);
	const debug = espDebug({ xtensa: model.key === 'classic', cores: model.cores,
		ram: { start: base, length: parseInt(model.end, 16) - base } }, active, () => active().now());
	const pins = espPins(model);
	const spi = new SpiMaster(core, mhz);
	const wires = core.wire_events ? new PeripheralWires(core as WireExports, mhz, model.key === 'classic') : undefined;
	const pad = (io: number) => model.key === 'classic' && io >= 34 ? 0 : active().pad(io);
	const registers = debug.registers;
	debug.registers = i => {
		const cpu = active();
		const regs = registers(i);
		regs['GPIO.IN'] = cpu.levels(0) >>> 0;
		regs['GPIO.IN1'] = cpu.levels(1) >>> 0;
		// Per-pad observations, never a synthesized full GPIO register.
		for (const pin of pins) regs['PAD.IO' + pin] = pad(pin);
		return regs;
	};
	return {
		coldBoot: () => start(model, module, rom, image),
		debug, cycles_per_us: () => mhz, cycles: () => active().now(),
		pad(io) {
			const drive = spi.pad(io) ?? wires?.pad(io);
			if (drive) return drive;
			const value = pad(io);
			return { high: (value & 3) === 3, low: (value & 3) === 2, pullUp: !!(value & 4), pullDown: !!(value & 8) };
		},
		pinConfiguration(io) {
			const alternate = spi.configuration(io) ?? wires?.configuration(io);
			if (alternate) return alternate;
			// A released line alone cannot distinguish a GPIO input from an alternate function.
			return pad(io) & 2 ? { mode: 'output' } : undefined;
		},
		receive(levels, volts, vdd) {
			wires?.receive(levels, volts, vdd);
			spi.receive(levels);
			for (const [pin, high] of levels) active().input(pin, Number(high));
		},
		get next() { return Math.min(spi.next, wires?.next ?? Infinity); },
		update(now, flags) {
			const changed = wires?.update(now, flags);
			return spi.update(now, flags) || !!changed;
		},
		run(end) {
			const cpu = active();
			if (!Number.isSafeInteger(end) || end < cpu.now()) throw Error('无效截止时间');
			const flags = cpu.run(end);
			if (flags & event.stopped) throw Error(model.name + ' 引擎停止，请检查镜像、启动条件或不支持的外设');
			return flags & event.pads;
		},
		uartObserved: true, uart: () => take(active().console()), free: () => { core = undefined; },
	};
}
