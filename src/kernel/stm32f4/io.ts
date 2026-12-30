import type { PadDrive, PinConfiguration, PinPort } from '../port.ts';
import { Clocks, PWR, RCC } from './clocks.ts';
import { Interrupts, SysTick } from './io/interrupts.ts';

const GPIO = 0x40020000, SYSCFG = 0x40013800, EXTI = 0x40013c00, SYSTICK = 0xe000e010;
const names = ['MODER', 'OTYPER', 'OSPEEDR', 'PUPDR', 'IDR', 'ODR', 'BSRR', 'LCKR', 'AFRL', 'AFRH'];
const extiIrq = (line: number) => line < 5 ? 6 + line : line < 10 ? 23 : 40;
const extiNames = ['IMR', 'EMR', 'RTSR', 'FTSR', 'SWIER', 'PR'];

// RM0090 chapters 8, 9, 12. Input levels belong to the solved circuit;
// ODR is only a latch. Peripheral outputs never overwrite that latch.
export class F429IO implements PinPort {
	readonly clocks: Clocks;
	alternate?: (io: number, af: number) => boolean | undefined;
	afterIrq?: (irq: number) => void;
	private now = 0;
	private ports = Array.from({ length: 11 }, () => new Uint32Array(10));
	private lines = new Uint16Array(6);
	private mapping = new Uint16Array(4);
	private controller = new Interrupts();
	private systick = new SysTick();

	constructor(hseMHz = 25, maxMHz = 180) {
		this.clocks = new Clocks(hseMHz, maxMHz);
		this.resetPorts(0x7ff);
	}

	private resetPorts(bits: number) {
		for (const [id, regs] of this.ports.entries()) {
			if (!(bits & (1 << id))) continue;
			const levels = regs[4];
			regs.fill(0);
			regs[4] = levels;
			if (id === 0) regs.set([0xa8000000, 0, 0x0c000000, 0x64000000]);
			if (id === 1) regs.set([0x280, 0, 0xc0, 0x100]);
		}
	}

	get next() { return Math.min(this.clocks.next, this.systick.next(this.now, this.clocks.hclk)); }

	advance(now: number) {
		if (!Number.isSafeInteger(now) || now < this.now) throw Error('F429 IO 时间无效');
		while (now > this.now) {
			const to = Math.min(now, this.clocks.next);
			this.systick.elapse(to - this.now, this.clocks.hclk, this.controller);
			this.clocks.advance(to);
			this.now = to;
		}
	}

	pend(irq: number) { this.controller.pend(irq); }
	takeIrq() { return this.controller.take(); }
	complete(irq: number) {
		this.controller.complete(irq);
		// A served line still asserted at exception return retriggers the IRQ.
		for (let i = 0; i < 16; i++)
			if (extiIrq(i) === irq && (this.lines[5] & this.lines[0] & (1 << i))) this.pend(irq);
		this.afterIrq?.(irq);
	}

	level(io: number) { return !!(this.ports[io >>> 4][4] & (1 << (io & 15))); }

	private functionNumber(io: number) {
		return (this.ports[io >>> 4][8 + ((io & 15) >>> 3)] >>> (4 * (io & 7))) & 15;
	}

	af(io: number, af: number) {
		const port = io >>> 4;
		return !!(this.clocks.ahb1 & (1 << port))
			&& ((this.ports[port][0] >>> (2 * (io & 15))) & 3) === 2 && this.functionNumber(io) === af;
	}

	pinConfiguration(io: number): PinConfiguration {
		const regs = this.ports[io >>> 4], pin = io & 15;
		const mode = (regs[0] >>> (2 * pin)) & 3;
		if (mode === 0 || mode === 3) return { mode: mode === 3 ? 'analog' : 'input' };
		const type = regs[1] & (1 << pin) ? 'open-drain' : 'push-pull';
		return mode === 2 ? { mode: 'alternate', function: 'AF' + this.functionNumber(io), type }
			: { mode: 'output', type };
	}

	pad(io: number): PadDrive {
		const port = io >>> 4, pin = io & 15, regs = this.ports[port];
		const mode = (regs[0] >>> (2 * pin)) & 3;
		const pull = mode === 3 ? 0 : (regs[3] >>> (2 * pin)) & 3;
		const output = mode === 1 ? !!(regs[5] & (1 << pin))
			: mode === 2 ? this.alternate?.(io, this.functionNumber(io)) : undefined;
		return {
			high: output === true && !(regs[1] & (1 << pin)),
			low: output === false,
			pullUp: pull === 1,
			pullDown: pull === 2,
		};
	}

	private trigger(pin: number) {
		const mask = 1 << pin;
		if (this.lines[0] & mask) {
			this.lines[5] |= mask;
			this.pend(extiIrq(pin));
		}
	}

	receive(levels: ReadonlyMap<number, boolean>, _volts?: ReadonlyMap<number, number | null>, _vdd?: number, _now?: number) {
		for (const [io, high] of levels) {
			const port = io >>> 4, pin = io & 15;
			const regs = this.ports[port], mask = 1 << pin;
			const digital = ((regs[0] >>> (2 * pin)) & 3) !== 3 && high;
			if (digital === !!(regs[4] & mask)) continue;
			regs[4] ^= mask;
			const source = (this.mapping[pin >>> 2] >>> (4 * (pin & 3))) & 15;
			if (source === port && (this.lines[digital ? 2 : 3] & mask)) this.trigger(pin);
		}
	}

	private access(address: number, width: number, value?: number) {
		if (![1, 2, 4].includes(width) || address % width) throw Error('F429 IO 访问宽度或对齐错误');
		const a = (address & ~3) >>> 0, shift = (address & 3) * 8;
		const mask = width === 4 ? 0xffffffff : ((1 << (8 * width)) - 1) << shift;
		const word = ((value ?? 0) << shift) & mask;
		const read = value === undefined;
		const merge = (old: number) => ((old & ~mask) | word) >>> 0;
		if (a >= GPIO && a < GPIO + this.ports.length * 0x400) {
			const port = (a - GPIO) >>> 10, index = (a & 0x3ff) >>> 2;
			if (index >= names.length || index === 7) throw Error('F429 未建模 GPIO 寄存器 0x' + a.toString(16));
			if (!(this.clocks.ahb1 & (1 << port)) || (this.clocks.ahb1Reset & (1 << port))) return 0;
			const regs = this.ports[port];
			if (read) return regs[index];
			if (index === 6) regs[5] = ((regs[5] & ~(word >>> 16)) | word) & 0xffff;
			else if (index === 4) throw Error('GPIO IDR 只读');
			else regs[index] = merge(regs[index]) & (index === 1 || index === 5 ? 0xffff : 0xffffffff);
		}
		else if (a >= RCC && a <= RCC + 0x8c || a === PWR || a === PWR + 4) {
			if (read) return this.clocks.read(a);
			this.clocks.write(a, width === 4 ? word >>> 0 : merge(this.clocks.read(a)));
			if (a === RCC + 0x10) this.resetPorts(this.clocks.ahb1Reset);
		}
		else if (a >= SYSCFG + 8 && a <= SYSCFG + 20) {
			if (!(this.clocks.apb2 & (1 << 14))) return 0;
			const index = (a - SYSCFG - 8) >>> 2;
			if (read) return this.mapping[index];
			this.mapping[index] = merge(this.mapping[index]);
		}
		else if (a >= EXTI && a <= EXTI + 20) {
			const index = (a - EXTI) >>> 2;
			if (read) return this.lines[index];
			if (word & ~0xffff) throw Error('EXTI 仅建模 GPIO 0～15');
			if (index === 5) {
				this.lines[5] &= ~word;
				this.lines[4] &= ~word;
			}
			else if (index === 4) {
				for (let i = 0; i < 16; i++)
					if (word & ~this.lines[4] & (1 << i)) this.trigger(i);
				this.lines[4] |= word;
			}
			else {
				if (index === 1 && word) throw Error('未建模 EXTI 事件唤醒');
				this.lines[index] = merge(this.lines[index]);
			}
		}
		else if (a >= SYSTICK && a <= SYSTICK + 12) {
			if (width !== 4) throw Error('SysTick 仅支持字访问');
			if (read) return this.systick.read(a - SYSTICK);
			this.systick.write(a - SYSTICK, word);
		}
		else if (a >= 0xe000e100 && a <= 0xe000ed20) {
			if (read) return this.controller.read(a);
			this.controller.write(a, word, mask);
		}
		else throw Error('F429 未建模 IO 0x' + a.toString(16));
		return 0;
	}

	read(address: number, width = 4): number {
		const result = this.access(address, width) >>> ((address & 3) * 8);
		return width === 4 ? result : result & ((1 << (width * 8)) - 1);
	}
	write(address: number, width: number, value: number) { this.access(address, width, value); }

	snapshot(): Record<string, number> {
		const data: Record<string, number> = {
			...this.clocks.snapshot(), ...this.controller.snapshot(), ...this.systick.snapshot(),
		};
		for (const [port, regs] of this.ports.entries()) {
			for (const [index, name] of names.entries()) {
				if (index === 6 || index === 7) continue;
				data['GPIO' + String.fromCharCode(65 + port) + '.' + name] = regs[index];
			}
		}
		for (let i = 0; i < this.mapping.length; i++) data['SYSCFG.EXTICR' + (i + 1)] = this.mapping[i];
		for (let i = 0; i < this.lines.length; i++) data['EXTI.' + extiNames[i]] = this.lines[i];
		return data;
	}
}
