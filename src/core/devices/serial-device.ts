import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';
import type { Branch, CircuitSolver } from '../solver/solver.ts';
import { UartWire } from './uart-wire.ts';

export function createSerialPins(def: Definition, nets: string[]) {
	const port = (role: string) => {
		const pin = def.pins.find(p => p.role === role);
		const net = pin && nets[Number(pin.number)];
		if (!net)
			throw new Error(`${def.match.mpn} 缺少端口 ${role}`);
		return net;
	};
	return { vdd: port('VDD'), gnd: port('GND'), rx: port('RX'), tx: port('TX') };
}

export type SerialPins = ReturnType<typeof createSerialPins>;

export function checkSerialPins(
	board: RuntimeCircuit, part: RuntimePart, pins: SerialPins,
	{ root, high, low }: { root: (net: string) => string; high: string; low: string },
) {
	if (!board.pinSimulation)
		throw new Error(`${part.ref} 串口连接器需要逐位电气内核`);
	const { vdd, gnd, rx, tx } = pins;
	if (root(vdd) !== high || root(gnd) !== low)
		throw new Error(`${part.ref} 请将 VDD 接 3.3 V，GND 与主控共地`);
	if (root(rx) === root(tx))
		throw new Error(`${part.ref} RX 和 TX 短接，请分别连接主控的发送和接收脚`);
	const warnings: string[] = [];
	for (const [role, net] of [['RX', rx], ['TX', tx]]) {
		if ([high, low].includes(root(net)))
			throw new Error(`${part.ref} ${role} 直连电源或地`);
		if (!board.parts.some(p => p !== part && p.nets.includes(net)))
			warnings.push(`${part.ref} ${role} 未连接`);
	}
	return warnings;
}

export const baudRates = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

// An asynchronous client can only queue bytes. Only the circuit coordinator
// may advance the shift register and change the drive on a real net.
export abstract class SerialDevice {
	readonly pins: SerialPins;
	private hostTime?: () => number;
	private wire: UartWire;
	private idleUntil: number;
	private incoming: { bytes: Uint8Array; until: number }[] = [];
	private waiting = 0;
	protected mhz: number;
	protected now = 0;
	protected rxBytes = 0;
	private sent = 0;
	private lost = 0;

	constructor(pins: SerialPins, mhz: number, baud: number, hostTime?: () => number) {
		this.pins = pins;
		this.hostTime = hostTime;
		this.mhz = mhz;
		// Give the receiver and probes a full idle bit before a power-on
		// notification, so its start edge is visible on the solved line.
		this.idleUntil = Math.ceil(mhz * 1e6 / baud);
		this.wire = new UartWire(mhz, baud, (byte) => {
			this.rxBytes++;
			this.accept(byte);
		});
	}

	protected abstract accept(byte: number): void;
	protected dropped(_message: string) {}
	protected damagedFrame() {}
	protected transmitting(_tick: number, _bytes: Uint8Array) {}

	protected enqueue(bytes: Uint8Array) {
		if (this.waiting + this.wire.pending + bytes.length > 4096 || this.incoming.length >= 64 || !bytes.length) {
			this.drop('串口发送队列已满或数据为空');
			return false;
		}
		this.incoming.push({ bytes: bytes.slice(), until: this.hostTime ? this.hostTime() + 30000 : Infinity });
		this.waiting += bytes.length;
		return true;
	}

	protected drop(message: string) {
		this.lost++;
		this.dropped(message);
	}

	protected counters() {
		return { rxBytes: this.rxBytes, txBytes: this.sent - this.wire.pending, errors: this.lost + this.wire.errors };
	}

	get next() { return Math.min(this.wire.next, this.idleUntil); }
	get queued() { return !this.wire.pending && this.incoming.length > 0; }

	stamp(branches: Branch[]) {
		const { tx, vdd, gnd } = this.pins;
		branches.push({ a: tx, b: this.wire.high ? vdd : gnd, r: 30, drop: 0 });
	}

	observe(now: number, net: CircuitSolver) {
		this.now = now;
		const { rx, vdd, gnd } = this.pins;
		const input = net.voltage(rx, gnd);
		const supply = net.voltage(vdd, gnd);
		const level = input === null || !supply ? undefined : input >= 0.75 * supply ? true : input <= 0.25 * supply ? false : undefined;
		const before = this.wire.high;
		const errors = this.wire.errors;
		this.wire.update(now, level);
		if (this.wire.errors !== errors)
			this.damagedFrame();
		// Skip replies which expired while the simulator was paused.
		if (now >= this.idleUntil)
			this.idleUntil = Infinity;
		while (this.idleUntil === Infinity && this.queued) {
			const reply = this.incoming.shift()!;
			this.waiting -= reply.bytes.length;
			if ((this.hostTime && reply.until < this.hostTime()) || !this.wire.send(reply.bytes, now))
				this.drop('串口回复已过期或过长');
			else {
				this.sent += reply.bytes.length;
				this.transmitting(now, reply.bytes);
			}
		}
		return before !== this.wire.high;
	}

	cancelQueued() {
		this.incoming.length = this.waiting = 0;
	}

	stop() {
		this.cancelQueued();
		this.wire.reset();
	}
}
