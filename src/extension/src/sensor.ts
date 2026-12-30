import type { Wiring } from '../../core/devices/wiring.ts';
import type { Definition } from './registry.ts';
import type { Cpu } from './session.ts';
import { Environment } from './environment.ts';
import { FirmwareStopped } from './firmware-log.ts';

export type { Wiring } from '../../core/devices/wiring.ts';
interface Part {
	memory: WebAssembly.Memory;
	part_buffer: () => number;
	part_buffer_len: () => number;
	part_abi_version: () => number;
	part_register: () => number;
	part_configure: (size: number) => void;
	part_on_bus: (size: number) => number;
	part_on_input: (size: number) => void;
	part_on_pins: (pins: bigint, time: bigint) => void;
	part_poll: (time: bigint) => number;
}
interface Frame {
	simTimeNs?: string;
	gpioLevel?: { pin: number; level: boolean };
	registerAck?: { accepted: boolean; pinLevels: string };
	busRequest?: { correlationId: string; i2c?: { addr: number; write: Uint8Array; readLen: number } };
}
interface Codec<T> { encode: (data: object) => { finish: () => Uint8Array }; decode: (data: Uint8Array) => T }
export interface Protocol {
	PartConfig: Codec<object>;
	EmulatorMessage: Codec<Frame>;
	Register: Codec<{ claims: { i2c?: { sdaPin: number; sclPin: number; addr: number } }[] }>;
	BusRequest: Codec<object>;
	BusReply: Codec<{ correlationId: string; op: number; data: Uint8Array; ack: boolean }>;
}

// Trusted bundled SHT31 only. Execute both Wasm modules on the same scheduled
// slice so a paused or stopped EDA session has no background firmware loop.
export async function createSensor(cpu: Cpu, wiring: Wiring, binary: Uint8Array, pb: Protocol, def: Definition) {
	const { instance } = await WebAssembly.instantiate(Uint8Array.from(binary), {});
	const part = instance.exports as unknown as Part;
	if (part.part_abi_version() !== 1)
		throw new Error('SHT31 模型 ABI 不兼容');
	function buffer(n: number) {
		if (n <= 0 || n > part.part_buffer_len())
			throw new Error('SHT31 消息长度异常');
		const offset = part.part_buffer();
		return new Uint8Array(part.memory.buffer, offset, n);
	}
	function write(bytes: Uint8Array) {
		buffer(bytes.length).set(bytes);
		return bytes.length;
	}
	part.part_configure(write(pb.PartConfig.encode(wiring).finish()));
	const registration = pb.Register.decode(buffer(part.part_register()));
	const claim = registration.claims[0]?.i2c;
	if (!claim || claim.addr !== wiring.addr || claim.sdaPin !== wiring.pins.SDA || claim.sclPin !== wiring.pins.SCL)
		throw new Error('SHT31 注册引脚与图纸不一致');
	const send = (message: object) => cpu.cosim_push_inbound('sensor', pb.EmulatorMessage.encode(message).finish());
	// Watch actual pad events. Hardware I2C may expose transactions only.
	const watchPins = [wiring.pins.SDA, wiring.pins.SCL];
	const edges: { pin: number; level: boolean; ns: string }[] = [];
	let edgeCount = 0;
	cpu.cosim_attach(1000);
	send({ register: { ...registration, claims: [...registration.claims, { gpio: { watchPins } }] } });
	let ready = false;
	let reads = 0;
	const inputs = def.inputs.map(input => ({ ...input, value: input.initial }));
	const bus: string[] = [];
	const frames: { sequence: number; simNs: string; protocol: string; address: number; ack: boolean; writeHex: string; readLen: number; responseHex: string }[] = [];
	let transactions = 0;
	const hex = (bytes: Uint8Array) => Array.from(bytes.subarray(0, 32), byte => byte.toString(16).padStart(2, '0')).join(' ') + (bytes.length > 32 ? ' …' : '');
	let last = 0n;
	function drain() {
		for (let i = 0; i < 4096; i++) {
			const bytes = cpu.cosim_take_outbound();
			if (!bytes?.length)
				return;
			const offset = 2 + bytes[0] + 256 * bytes[1];
			const msg = pb.EmulatorMessage.decode(bytes.subarray(offset));
			last = BigInt(String(msg.simTimeNs ?? 0));
			if (msg.registerAck) {
				if (!msg.registerAck.accepted)
					throw new Error('主控拒绝 SHT31 总线注册');
				part.part_on_pins(BigInt(String(msg.registerAck.pinLevels)), last);
				ready = true;
			}
			if (msg.gpioLevel && watchPins.includes(msg.gpioLevel.pin)) {
				edgeCount++;
				edges.push({ pin: msg.gpioLevel.pin, level: Boolean(msg.gpioLevel.level), ns: last.toString() });
				if (edges.length > 256)
					edges.shift();
			}
			const request = msg.busRequest;
			if (request) {
				if (!ready || request.i2c?.addr !== wiring.addr)
					throw new Error('SHT31 事务路由异常');
				const reply = pb.BusReply.decode(buffer(part.part_on_bus(write(pb.BusRequest.encode(request).finish()))));
				if (String(reply.correlationId) !== String(request.correlationId) || reply.op !== 1)
					throw new Error('SHT31 应答关联错误');
				send({ busReply: reply });
				const req = request.i2c;
				const action = [req.write.length && `写 ${hex(req.write)}`, req.readLen && `读 ${req.readLen} B`].filter(Boolean).join(' · ');
				transactions++;
				frames.push({
					sequence: transactions,
					simNs: last.toString(),
					protocol: def.bus.kind,
					address: req.addr,
					ack: reply.ack,
					writeHex: hex(req.write),
					readLen: req.readLen,
					responseHex: hex(reply.data),
				});
				if (frames.length > 60)
					frames.shift();
				bus.unshift(`#${transactions}  ${(Number(last) / 1e6).toFixed(3)} ms  I²C 0x${req.addr.toString(16)}  ${reply.ack ? 'ACK' : 'NACK'}\n${action}${reply.data.length ? ` → ${hex(reply.data)}` : ''}`);
				if (bus.length > 60)
					bus.pop();
				if (reply.ack && reply.data.length)
					reads++;
			}
			const length = part.part_poll(last);
			if (length)
				cpu.cosim_push_inbound('sensor', buffer(length));
		}
		throw new Error('SHT31 消息队列未收敛');
	}
	function set(name: string, value: number) {
		const input = inputs.find(i => i.name === name);
		if (!input || !Number.isFinite(value) || value < input.min || value > input.max)
			return false;
		part.part_on_input(write(new TextEncoder().encode(`set:${name}=${value}`)));
		input.value = value;
		return true;
	}
	const environment = new Environment(inputs, set);
	cpu.cosim_service();
	drain();
	if (!ready || !cpu.cosim_has_consumer())
		throw new Error('SHT31 未挂载');
	return {
		wiring,
		get reads() { return reads; },
		inputs,
		bus,
		frames,
		edges,
		get edgeCount() { return edgeCount; },
		get transactions() { return transactions; },
		set,
		environment,
		service() {
			environment.advance(cpu.cycles() / cpu.cycles_per_us());
			cpu.cosim_service();
			drain();
		},
		advance(writeConsole: (chunk: string) => void) {
			const end = Date.now() + 30;
			for (let i = 0; i < 60 && Date.now() < end; i++) {
				const out = cpu.run_batch(50000);
				environment.advance(cpu.cycles() / cpu.cycles_per_us());
				if (out)
					writeConsole(out);
				drain();
				if (cpu.faulted() || cpu.needs_restart())
					throw new FirmwareStopped(`固件停止或请求重启 ${out.slice(-200)}`);
				if (out.includes('\n'))
					break;
			}
		},
	};
}
export type Sensor = Awaited<ReturnType<typeof createSensor>>;
