import { event, type AssetReader, type TimedChip } from '../../port.ts';
import { bind, createEmulator, inflateRaw } from './engine.mjs';
import chips from './chips.json' with { type: 'json' };

interface Config {
	architecture: string; ports: string[]; svd: string; label: string; flash_size: number; ram_size: number; gpioBanks: number;
	flashBase?: number; extraRam?: { addr: number; size: number }[];
	strictCm0?: boolean; strictCm3?: boolean; v8m?: boolean;
}
export const machines: Readonly<Record<string, Config>> = chips;
function memory(key: string, chip: Config) {
	const axis = key === 'stm32n657x0' && chip.extraRam?.find(r => r.addr === 0x34000000);
	return axis ? { start: axis.addr, length: axis.size } : { start: 0x20000000, length: chip.ram_size };
}
export function inspectMachine(key: string, image: Uint8Array) {
	if (!Object.hasOwn(machines, key)) throw Error('未知的上游 STM32 配置');
	const chip = machines[key];
	if (image.length < 10 || image.length > chip.flash_size) throw Error('固件长度超出所选 Flash');
	const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
	const sp = view.getUint32(0, true), pc = view.getUint32(4, true);
	const ram = memory(key, chip);
	if (sp % 8 || sp <= ram.start || sp > ram.start + ram.length) throw Error('初始栈未对齐或不在目标主 SRAM');
	const offset = (pc & ~1) - (chip.flashBase ?? 0x08000000);
	if (!(pc & 1) || offset < 8 || offset + 2 > image.length ||
		(view.getUint16(offset, true) >= 0xe800 && offset + 4 > image.length)) throw Error('无效的 Thumb 启动地址');
}

// Host ticks are nanoseconds. RCC owns the live clock in Hz. Carry partial
// instructions across host deadlines so slicing never speeds up the guest.
const unit = 1_000_000_000;
export async function bootMachine(key: string, image: Uint8Array, asset: AssetReader): Promise<TimedChip> {
	inspectMachine(key, image);
	const chip = machines[key];
	const [wasm, xml] = await Promise.all([asset('stm32-machine.wasm'), asset(chip.svd + '.bin')]);
	const api = bind(Uint8Array.from(wasm));
	const emu = await createEmulator({
		...chip, bindings: api, firmware: Uint8Array.from(image), chipHint: chip.svd.slice(0, -4),
		svdXml: new TextDecoder().decode(inflateRaw(xml)), flash_base: chip.flashBase,
		vector_table: chip.flashBase, extra_ram: chip.extraRam, tb: false, enable_irqs: true, freertos: true,
	});
	const cpu = emu.preludeCpu;
	const ram = memory(key, chip);
	const snapshots = new Map<number, Uint32Array>();
	const inputs = new Map<number, boolean>();
	const modes = ['input', 'output', 'alternate', 'analog'] as const;
	function bank(id: number) {
		const p = id >>> 4;
		let regs = snapshots.get(p);
		if (!regs) {
			regs = api.prelude_gpio(p);
			snapshots.set(p, regs);
		}
		return regs;
	}
	let now = 0, credit = 0, count = 0, retired = 0, closed = false;
	let clock = api.prelude_hclk();
	api.prelude_changes();
	function check() {
		if (closed) throw Error('主控已释放');
		if (!clock || clock > unit) throw Error(key + ' 上游 RCC 频率无效 ' + clock);
	}
	check();
	const pc = () => { check(); return (cpu.get_pc() & ~1) >>> 0; };
	return {
		cycles_per_us: () => 1000,
		cycles: () => now,
		debug: {
			ram, pc, pcAlignment: 2, retired: () => retired,
			state: () => { check(); return cpu.sleeping() ? 'waiting' : 'ready'; },
			nextInstruction: () => now + Math.ceil((unit - credit) / clock),
			registers() {
				check();
				return { ...emu.getRegisters(), PC: pc(), MSP: cpu.get_msp(), IPSR: cpu.get_ipsr(),
					PRIMASK: cpu.get_primask(), HCLK: clock };
			},
			peek(address) {
				check();
				if (!Number.isSafeInteger(address) || address < ram.start || address >= ram.start + ram.length)
					throw Error('调试读仅允许主 SRAM');
				return cpu.mem_read(address, 1)[0];
			},
		},
		run(until) {
			check();
			if (!Number.isSafeInteger(until) || until < now) throw Error('无效的仿真时限');
			if (until === now) return 0;
			const budget = Math.min(2048, Math.floor((credit + (until - now) * clock) / unit));
			if (!budget) {
				credit += (until - now) * clock;
				now = until;
				return 0;
			}
			const sleeping = cpu.sleeping();
			const result = emu.step(sleeping ? 1 : budget);
			const consumed = result.instCount - count;
			if (result.stopped || result.halted || consumed < 1 || consumed > budget)
				throw Error(key + ' 上游停止或越过时限 @0x' + (cpu.fault_pc() || pc()).toString(16) + ' ' + consumed + '/' + budget);
			const delta = Math.ceil((consumed * unit - credit) / clock);
			credit += delta * clock - consumed * unit;
			now += delta;
			count = result.instCount;
			if (!sleeping) retired += consumed;
			const flags = api.prelude_changes();
			if (flags & 2) { clock = api.prelude_hclk(); check(); }
			if (flags) snapshots.clear();
			return flags ? event.pads : 0;
		},
		pinConfiguration(id) {
			check();
			const regs = bank(id), bit = id & 15;
			if (!regs.length) return;
			const mode = modes[(regs[0] >>> (bit * 2)) & 3];
			return { mode, type: (regs[1] & (1 << bit)) ? 'open-drain' : 'push-pull' };
		},
		pad(id) {
			check();
			const r = bank(id), bit = id & 15, mask = 1 << bit;
			const mode = (r[0] >>> (2 * bit)) & 3;
			const pull = (r[2] >>> (2 * bit)) & 3;
			const drive = mode === 1 || (mode === 2 && !!(r[4] & mask));
			const high = !!((mode === 2 ? r[5] : r[3]) & mask);
			return { high: drive && high && !(r[1] & mask), low: drive && !high,
				pullUp: pull === 1, pullDown: pull === 2 };
		},
		receive(levels) {
			check();
			for (const [id, high] of levels) {
				if (inputs.get(id) === high) continue;
				api.gpio_set_input(id >>> 4, id & 15, high);
				inputs.set(id, high);
			}
		},
		uart: () => { check(); return emu.drainUart(); },
		uartObserved: true,
		free() { if (!closed) emu.close(); closed = true; },
	};
}
