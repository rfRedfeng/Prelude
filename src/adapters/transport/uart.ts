import type { DeviceDriver, ModelEnvironment, RuntimePart } from '../../core/api/index.ts';
import type { SerialPins } from '../../core/devices/serial-device.ts';
import type { CircuitSolver } from '../../core/solver/solver.ts';
import { resolveTopology } from '../../core/circuit/topology.ts';
import { baudRates, checkSerialPins, createSerialPins, SerialDevice } from '../../core/devices/serial-device.ts';
import { com, mqtt } from './profiles.ts';

export interface UartBinding {
	baud?: number;
	replay?: readonly { atUs: number; bytes: readonly number[] }[];
}

// Only trusted host code can supply a factory. Neither the circuit nor a
// replay file selects a host resource, connection URL, or physical port.
export interface UartEndpoint {
	receive: (byte: number, tick: number) => void;
	stop: () => void;
}
export interface UartAccess {
	profile: string;
	open: (enqueue: (bytes: Uint8Array) => boolean) => UartEndpoint;
}

function byte(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255;
}

function settings(uid: string, binding: UartBinding) {
	if (!binding || typeof binding !== 'object' || Array.isArray(binding)
		|| Object.keys(binding).some(key => key !== 'baud' && key !== 'replay'))
		throw Error(uid + ' 串口仅接受 baud 和 replay');
	const { baud = 115200, replay = [] } = binding;
	if (!baudRates.includes(baud) || !Array.isArray(replay))
		throw Error(uid + ' 波特率或回放数据无效');
	let last = -1;
	const frames = replay.map(event => {
		if (!event || Object.keys(event).some(key => key !== 'atUs' && key !== 'bytes')
			|| !Number.isSafeInteger(event.atUs) || event.atUs < Math.max(0, last) || !Array.isArray(event.bytes)
			|| !event.bytes.length || event.bytes.length > 1024 || !Array.from(event.bytes).every(byte))
			throw Error(uid + ' 回放须按绝对微秒排序，每帧包含 1 至 1024 个字节');
		last = event.atUs;
		return { atUs: last, bytes: Uint8Array.from(event.bytes) };
	});
	return { baud, frames };
}

class Endpoint extends SerialDevice {
	private frames: { tick: number; bytes: Uint8Array }[];
	private cursor = 0;
	private received: { tick: number; byte: number }[] = [];
	private transmitted: { tick: number; bytes: number[] }[] = [];
	private truncated = false;
	private host?: UartEndpoint;
	private stopped = false;

	constructor(pins: SerialPins, mhz: number, config: ReturnType<typeof settings>) {
		super(pins, mhz, config.baud);
		this.frames = config.frames.map(({ atUs, bytes }) => {
			const tick = atUs * mhz;
			if (!Number.isSafeInteger(tick)) throw Error('回放时刻超出时钟范围');
			return { tick, bytes };
		});
	}

	connect(access: UartAccess) {
		this.host = access.open(bytes => !this.stopped && bytes instanceof Uint8Array && bytes.length <= 1024 && this.enqueue(bytes));
	}

	input(name: string, value: unknown) {
		return name === 'byte' && byte(value) && !this.host && !this.frames.length && this.enqueue(Uint8Array.of(value));
	}

	override get next() {
		return Math.min(super.next, this.frames[this.cursor]?.tick ?? Infinity);
	}

	override observe(now: number, net: CircuitSolver) {
		while (this.cursor < this.frames.length && this.frames[this.cursor].tick <= now) {
			const frame = this.frames[this.cursor++];
			if (frame.tick !== now || !this.enqueue(frame.bytes))
				throw Error('回放未在指定时刻入队 · ' + frame.tick);
		}
		return super.observe(now, net);
	}

	protected override transmitting(tick: number, bytes: Uint8Array) {
		if (this.transmitted.length < 1024) this.transmitted.push({ tick, bytes: [...bytes] });
		else this.truncated = true;
	}

	protected accept(byte: number) {
		if (this.received.length < 8192) this.received.push({ tick: this.now, byte });
		else this.truncated = true;
		this.host?.receive(byte, this.now);
	}

	report() {
		return {
			mode: this.host ? 'host' : 'offline',
			ticksPerUs: this.mhz,
			...this.counters(),
			received: this.received, transmitted: this.transmitted, truncated: this.truncated,
			remainingFrames: this.frames.length - this.cursor,
		};
	}

	override stop() {
		if (this.stopped) return;
		this.stopped = true;
		try { this.host?.stop(); }
		finally { super.stop(); }
	}
}

export function installUart(
	models: ModelEnvironment, drivers: Map<string, DeviceDriver>,
	bindings: ReadonlyMap<string, UartBinding> = new Map(),
	authorized: ReadonlyMap<string, UartAccess> = new Map(),
) {
	const configs = new Map([...bindings].map(([uid, binding]) => [uid, settings(uid, binding)]));
	const defaults = settings('', {});
	// Boot may await firmware after preflight. Keep approvals scoped to the
	// actual part in this assembly, even for simultaneous runs of the same UID.
	const approvals = new WeakMap<RuntimePart, { access: UartAccess; open: UartAccess['open'] }>();
	function checkedAccess(part: RuntimePart) {
		const access = authorized.get(part.uid);
		if (access && (access.profile !== part.profile || typeof access.open !== 'function' || configs.get(part.uid)?.frames.length))
			throw Error(part.uid + ' 宿主授权无效、模型不符或与离线回放冲突');
		return access;
	}
	const driver: DeviceDriver = {
		validate({ board, part }) {
			approvals.delete(part);
			const access = checkedAccess(part);
			const pins = createSerialPins(models.definition(part.profile), part.nets);
			const { supplyRoot: root, high, low } = resolveTopology(board, new Set(), models.targets);
			board.warnings.push(...checkSerialPins(board, part, pins, { root, high, low }));
			if (access) approvals.set(part, { access, open: access.open });
		},
		install({ part, bus, mhz }) {
			const approval = approvals.get(part);
			approvals.delete(part);
			const access = checkedAccess(part);
			if (approval?.access !== access || approval?.open !== access?.open)
				throw Error(part.uid + ' 预检后宿主授权已变更，请重新装配');
			const pins = createSerialPins(models.definition(part.profile), part.nets);
			const port = new Endpoint(pins, mhz, configs.get(part.uid) ?? defaults);
			bus.install(part.uid, port);
			if (access) port.connect(access);
			return { set: (name, value) => port.input(name, value), observe: () => port.report() };
		},
	};
	for (const profile of [com, mqtt]) {
		if (drivers.has(profile.id)) throw Error('重复的器件驱动 ' + profile.id);
		models.registerDevice(profile);
		drivers.set(profile.id, driver);
	}
}
