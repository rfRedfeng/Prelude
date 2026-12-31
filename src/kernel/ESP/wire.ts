import type { PinConfiguration } from '../port.ts';
import { Master } from './i2c-master.ts';
import type { Registers } from './c3.ts';
import { UartWire } from '../../core/devices/uart-wire.ts';

export interface WireExports extends Registers {
	memory: WebAssembly.Memory;
	buffer(n: number): number;
	wire_events(): number;
	wire_routes(): number;
	wire_receive(byte: number): void;
	now(): number;
}

export class PeripheralWires {
	private cpu: WireExports;
	private i2c: Master;
	private uart: UartWire;
	private input?: boolean;
	private start = Infinity;
	private pending: number[] = [];
	private routes = new Map<number, number>();
	private scl = 255;
	private sda = 255;
	private rx = 255;
	constructor(cpu: WireExports, mhz: number, classic: boolean) {
		this.cpu = cpu;
		this.i2c = new Master(cpu, mhz, classic);
		this.uart = new UartWire(mhz, 115200, byte => cpu.wire_receive(byte));
	}
	get next() { return Math.min(this.i2c.next, this.uart.next, this.start); }
	receive(levels: ReadonlyMap<number, boolean>, volts: ReadonlyMap<number, number | null>, vdd: number) {
		this.i2c.scl = !!levels.get(this.scl);
		this.i2c.sda = !!levels.get(this.sda);
		const v = volts.get(this.rx);
		this.input = v == null ? undefined : v >= vdd * 0.75 ? true : v <= vdd * 0.25 ? false : undefined;
		this.uart.observe(this.cpu.now(), this.input);
	}
	configuration(pin: number): PinConfiguration | undefined {
		const role = this.routes.get(pin);
		if (role === 0 || role === 1)
			return { mode: 'alternate', type: 'open-drain', function: role ? 'I²C0 SDA' : 'I²C0 SCL' };
		if (role === 2 || pin === this.rx)
			return { mode: 'alternate', function: role === 2 ? 'UART1 TX' : 'UART1 RX' };
	}

	pad(pin: number) {
		const role = this.routes.get(pin);
		if (role === undefined) return;
		const low = role === 0 ? this.i2c.sclLow : role === 1 ? this.i2c.sdaLow : !this.uart.high;
		return { low, high: role === 2 && !low, pullUp: false, pullDown: false };
	}
	update(now: number, flags: number) {
		const cpu = this.cpu;
		const bus = this.i2c;
		const event = cpu.wire_events();
		if (flags || event) {
			const length = cpu.wire_routes();
			const ptr = cpu.buffer(0);
			const v = new DataView(cpu.memory.buffer, ptr, length);
			const baud = v.getUint32(27, true);
			this.routes.clear();
			for (let role = 0; role < (baud ? 3 : 2); role++) {
				const mask = v.getBigUint64(8 * role, true);
				for (let i = 0; i < 64; i++)
					if (mask & 1n << BigInt(i)) this.routes.set(i, role);
			}
			this.scl = v.getUint8(24);
			this.sda = v.getUint8(25);
			const rx = baud ? v.getUint8(26) : 255;
			if (rx !== this.rx) { this.uart.resetRx(); this.input = undefined; this.rx = rx; }
			if (baud && baud <= 1e7) this.uart.setBaud(baud);
			if (length > 31) {
				if (!baud) throw Error('UART1 尚未配置时钟');
				if (this.pending.length + length - 31 > 4096) throw Error('UART1 发送队列溢出');
				this.pending.push(...new Uint8Array(cpu.memory.buffer, ptr + 31, length - 31));
				// Settle the idle line before the first falling start edge.
				this.start = Math.min(this.start, now + 1);
			}
		}
		const start = now === this.start;
		if (start) {
			this.start = Infinity;
			if (!this.uart.send(this.pending, now)) throw Error('UART1 发送队列溢出');
			this.pending.length = 0;
		}
		if (event & 2) bus.reset();
		if (event & 5) bus.start(!!(event & 4));
		const step = !!(event & 5) || now === bus.next || bus.waitScl && bus.scl;
		if (step) bus.step(now);
		const changed = now === this.uart.next && this.uart.update(now, this.input);
		return start || step || changed || !!event;
	}
}
