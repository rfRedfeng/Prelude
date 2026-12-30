import type { Cpu } from './session.ts';
import type { StandaloneNetwork } from './standalone.ts';
import { checkSources, PortFeedback } from './port-feedback.ts';
import { checkImage } from './session.ts';

export interface Kernel {
	ccall: (name: string, result: 'number' | 'string', types: string[], args: string[]) => unknown;
	_startSimulation: () => void;
	_stopSimulation: () => void;
	_getSimulationTime: () => number;
	_getSimulationState: () => number;
	_setSimulationSpeed: (speed: number) => void;
	_stepSimulation: () => void;
}

export type Frame = Record<string, [number, number | string][]>;
interface Driver { io: number; net: string; rail: string; gate: string; probe: string; wire: string; mode: number }

export { bindPorts } from './replay-ports.ts';
export { attr } from './simulide-components.ts';

export interface Plan {
	circuit: string;
	step: number;
	drivers: Driver[];
	ids: Map<string, string>;
	publicKeys: Set<string>;
	meterKeys: string[];
	contacts: Map<string, string>;
	network: StandaloneNetwork;
}

// One solver step owns the interval. The kernel samples at its left edge.
// Feedback drives the CPU for that interval; CPU writes latch at the next
// boundary. Use the cumulative time, never setInterval or per-tick rounding.
export class PortEngine {
	private kernel: Kernel;
	private cpu: Cpu;
	private plan: Plan;
	private epoch: number;
	private frequency: number;
	private running = true;
	private failed = false;
	paused = false;
	elapsedPs = 0;
	samplePs = 0;

	get stepUs() {
		return this.plan.step / 1e6;
	}

	visible(channel: string) {
		return this.plan.publicKeys.has(channel.split('-').slice(0, 2).join('-'));
	}

	private feedback: PortFeedback;
	levels = new Map<number, { volts: number | null; ma: number; drive: number | null; quality: 'floating' | 'transition' | 'valid' }>();
	get nodes() { return this.feedback.nodes; }

	constructor(kernel: Kernel, cpu: Cpu, bytes: Uint8Array, plan: Plan) {
		checkImage(bytes);
		this.kernel = kernel;
		this.cpu = cpu;
		this.plan = { ...plan, drivers: plan.drivers.map(p => ({ ...p })) };
		this.feedback = new PortFeedback(plan.network);
		cpu.load_default_rom();
		cpu.load_firmware(bytes);
		this.frequency = cpu.cycles_per_us();
		if (cpu.cycles() !== 0 || !Number.isFinite(this.frequency) || this.frequency * plan.step < 1e6)
			throw new Error('CPU 初始状态或频率不支持此步长');
		if (kernel.ccall('loadCircuitFromFile', 'number', ['string', 'string'], ['gpio.sim', plan.circuit]) !== 0)
			throw new Error('电路加载失败');
		kernel._startSimulation();
		kernel._setSimulationSpeed(1);
		this.epoch = kernel._getSimulationTime();
	}

	private write(id: string, key: string, value: string) {
		if (this.kernel.ccall('updateCircuitData', 'number', ['string', 'string', 'string'], [id, key, value]) !== 1)
			throw new Error(`${id} 未接受 ${key}`);
	}

	private closed = new Set<string>();
	get lightCurrents() {
		return this.feedback.currents;
	}

	measurements(selected?: ReadonlySet<string>) {
		return this.feedback.measurements(selected);
	}

	voltage(a: string, b: string) {
		return this.feedback.voltage(a, b);
	}

	// The component's optical response is a separate solver channel from
	// the series wire current. Keep its original timestamp.
	lightSamples = new Map<string, [number, string]>();

	setContact(uid: string, closed: boolean) {
		const id = this.plan.contacts.get(uid);
		if (!this.running || this.failed || !id)
			throw new Error('求解器没有此开关');
		if (this.closed.has(uid) === closed)
			return;
		if (closed)
			checkSources(this.plan.network, new Set([...this.closed, uid]), this.plan.drivers);
		this.write(id, 'Checked', String(closed));
		if (closed)
			this.closed.add(uid);
		else this.closed.delete(uid);
	}

	setLoad(uid: string, ohms: number) {
		const id = this.plan.ids.get(uid);
		if (!this.running || this.failed || !id || !Number.isFinite(ohms) || ohms < 1 || ohms > 1e8)
			throw new Error('负载无效');
		this.write(id, 'Resistance', `${ohms} Ω`);
	}

	step(service?: () => void) {
		if (!this.running || this.failed)
			throw new Error('联算已终止');
		if (this.paused)
			return;
		this.failed = true;
		const k = this.kernel;
		const [out, , enabled] = this.cpu.gpio_state();
		let changed = false;
		for (const p of this.plan.drivers) {
			const mode = enabled & (1 << p.io) ? (out >> p.io) & 1 : -1;
			if (mode === p.mode)
				continue;
			if (mode >= 0)
				this.write(p.rail, 'Voltage', mode ? '3.3 V' : '0 V');
			// Checked toggles on each write in this kernel, even duplicate values.
			if (mode < 0 || p.mode < 0)
				this.write(p.gate, 'Checked', String(mode >= 0));
			p.mode = mode;
			changed = true;
		}
		if (changed)
			checkSources(this.plan.network, this.closed, this.plan.drivers);
		const before = this.epoch + this.elapsedPs;
		k._stepSimulation();
		const after = k._getSimulationTime();
		if (k._getSimulationState() !== 5 || !Number.isSafeInteger(after) || after !== before + this.plan.step)
			throw new Error('求解器停顿或跨步，停止联算');
		const frame: Frame = JSON.parse(String(k.ccall('getSimulationData', 'string', [], [])));
		const sample = (key: string) => {
			const item = frame[key]?.at(-1);
			if (!item || item[0] < before || item[0] >= after || typeof item[1] !== 'number' || !Number.isFinite(item[1]))
				throw new Error(`缺少本步电气采样 ${key}`);
			return item[1];
		};
		this.feedback.update(this.plan.drivers, this.closed, sample);
		for (const lamp of this.plan.network.lights) {
			const led = frame[lamp.led]?.at(-1);
			if (!led || !Number.isSafeInteger(led[0]) || led[0] < before || led[0] >= after || typeof led[1] !== 'string' || !/^\d+$/.test(led[1]) || !Number.isSafeInteger(Number(led[1])))
				throw new Error(`缺少本步 LED 亮度 ${lamp.led}`);
			// The Wasm optical channel can exceed the editor's byte range.
			// Saturate the displayed colour only, never the branch current.
			this.lightSamples.set(lamp.uid, [led[0], String(Math.min(255, Number(led[1])))]);
		}
		for (const p of this.plan.drivers) {
			const volts = this.nodes.get(p.net) ?? null;
			const ma = sample(p.wire) * 1000;
			const quality = volts === null ? 'floating' : volts > 0.3 * 3.3 && volts < 0.7 * 3.3 ? 'transition' : 'valid';
			if (quality === 'valid')
				this.cpu.gpio_set_input(p.io, volts! >= 0.7 * 3.3);
			this.levels.set(p.io, { volts, quality, ma: Math.abs(ma) < 1e-5 ? 0 : ma, drive: p.mode < 0 ? null : p.mode * 3.3 });
		}
		this.samplePs = before - this.epoch;
		this.elapsedPs = after - this.epoch;
		const target = Math.floor(this.elapsedPs / 1e6 * this.frequency);
		// I²C may yield at a transaction boundary inside this electrical
		// interval. Reply and consume only the remaining CPU budget.
		let uart = '';
		for (let n = 0; n < 32; n++) {
			uart += this.cpu.run_until(target - this.cpu.cycles());
			if (this.cpu.faulted() || this.cpu.cycles() > target || this.cpu.cycles_per_us() !== this.frequency)
				break;
			service?.();
			if (this.cpu.cycles() >= target || !service)
				break;
		}
		if (this.cpu.faulted() || this.cpu.cycles() !== target || this.cpu.cycles_per_us() !== this.frequency)
			throw new Error('CPU 停机或时钟改变，停止联算');
		this.failed = false;
		return { frame, uart };
	}

	stop() {
		if (this.running)
			this.kernel._stopSimulation();
		this.running = false;
	}
}
