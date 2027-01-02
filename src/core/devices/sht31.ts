import type { DeviceContext, DeviceDriver } from '../api/index.ts';
import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';
import type { ModelEnvironment } from '../registry/index.ts';
import type { Peripherals } from '../runtime/peripherals.ts';
import type { Wiring } from './wiring.ts';
import sensor from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };
import { resolveTopology } from '../circuit/topology.ts';
import { PinChannel } from '../solver/pin-channel.ts';
import { sensorWiring, terminal } from './wiring.ts';
import { Environment } from './environment.ts';
import { sensorSupply } from './sensor-power.ts';

// SHT3x-DIS tables 4, 8 and 19. Single-shot mode at 3.3 V, typical delays.
const delays = new Map([[0x2400, 12500], [0x240B, 4500], [0x2416, 2500], [0x2C06, 12500], [0x2C0D, 4500], [0x2C10, 2500]]);
function word(value: number) {
	const bytes = [value >> 8, value & 255];
	let crc = 255;
	for (const byte of bytes) {
		crc ^= byte;
		for (let i = 0; i < 8; i++)
			crc = ((crc << 1) ^ (crc & 128 ? 0x31 : 0)) & 255;
	}
	return [...bytes, crc];
}

// Device endpoint. No access to controller/FIFOs, just its own pin levels.
export class Sht31 {
	wiring: Wiring;
	inputs;
	environment;
	reads = 0;
	private mhz: number;
	private ready = 0;
	private measuringUntil = Infinity;
	get supplyUa() { return this.measuringUntil === Infinity ? 0.2 : 600; }
	get next() { return Math.min(this.releaseAt, this.measuringUntil); }
	private stretch = false;
	private response: number[] = [];
	private bytes: number[] = [];
	private status = 0x8010;
	private selected = false;
	private reading = false;
	private addressed = false;
	private active = false;
	private bit = 0;
	private data = 0;
	private index = 0;
	private ack = false;
	private sda = true;
	private scl = true;
	sdaLow = false;
	sclLow = false;
	get releaseAt() { return this.sclLow ? this.ready : Infinity; }

	constructor(def: Definition, wiring: Wiring, mhz = 160) {
		this.mhz = mhz;
		this.wiring = wiring;
		this.inputs = def.inputs.map(input => ({ ...input, value: input.initial }));
		this.environment = new Environment(this.inputs, (name, value) => this.set(name, value));
	}

	set(name: string, value: number) {
		const input = this.inputs.find(i => i.name === name);
		if (!input || !Number.isFinite(value) || value < input.min || value > input.max)
			return false;
		input.value = value;
		return true;
	}

	private accept(now: number) {
		if (!this.bytes.length) {
			this.bytes.push(this.data);
			return true;
		}
		if (this.bytes.length > 1)
			return false;
		this.bytes.push(this.data);
		const cmd = this.bytes[0] * 256 + this.data;
		const delay = delays.get(cmd);
		this.stretch = this.bytes[0] === 0x2C;
		this.response = [];
		this.ready = now;
		if (delay) {
			const t = this.inputs.find(i => i.name === 'temperature')!.value;
			const rh = this.inputs.find(i => i.name === 'humidity')!.value;
			this.response = [...word(Math.round((t + 45) / 175 * 65535)), ...word(Math.round(rh / 100 * 65535))];
			this.ready += this.mhz * delay;
			this.measuringUntil = this.ready;
		}
		else if (cmd === 0xF32D) {
			this.response = word(this.status);
		}
		else if (cmd === 0x3041) {
			this.status = 0;
		}
		else if (cmd === 0x30A2) {
			this.status = 0x8010;
			this.ready += this.mhz * 500;
		}
		else {
			this.status |= 2;
			return false;
		}
		return true;
	}

	observe(now: number, sda: boolean, scl: boolean) {
		if (now >= this.measuringUntil) this.measuringUntil = Infinity;
		const prevSda = this.sda;
		const prevScl = this.scl;
		this.sda = sda;
		this.scl = scl;
		if (this.sclLow && now >= this.ready)
			this.sclLow = false;
		if (scl && prevScl && prevSda !== sda) {
			this.active = !sda;
			this.addressed = this.selected = this.reading = this.sdaLow = false;
			this.bit = this.data = this.index = this.bytes.length = 0;
			return;
		}
		if (!this.active || scl === prevScl)
			return;
		if (scl) {
			this.bit++;
			if (this.bit <= 8) {
				this.data = this.data * 2 + Number(sda);
				if (this.bit === 8) {
					if (!this.addressed) {
						this.reading = !!(this.data & 1);
						const available = now >= this.ready || (this.reading && this.stretch);
						this.selected = this.data >> 1 === this.wiring.addr && available && (!this.reading || this.response.length > 0);
						this.ack = this.selected;
					}
					else if (this.selected && !this.reading) {
						this.ack = this.accept(now);
					}
				}
			}
			else if (this.addressed && this.selected && this.reading) {
				this.index++;
				if (this.index === 6)
					this.reads++;
				if (sda || this.index === this.response.length) {
					this.selected = false;
					this.response = [];
				}
			}
			return;
		}
		// Only change data while SCL is low. The ninth clock belongs to the receiver.
		if (this.bit === 8) {
			this.sdaLow = this.selected && (!this.addressed || !this.reading) && this.ack;
			return;
		}
		if (this.bit === 9) {
			if (!this.addressed && this.selected && this.reading && this.stretch && now < this.ready)
				this.sclLow = true;
			this.addressed = true;
			this.bit = this.data = 0;
		}
		this.sdaLow = this.selected && this.reading && !(this.response[this.index] & (128 >> this.bit));
	}
}

// Both entry points attach the same open-drain circuit endpoint. A passive
// observer, when present, receives solved levels only after convergence.
export function bindSht31(
	bus: Peripherals, part: RuntimePart, model: Sht31, definition: (id: string) => Definition,
	capture?: { sample: (cycle: number, sda: boolean, scl: boolean) => void },
) {
	const sda = terminal(part, 'SDA', definition);
	const scl = terminal(part, 'SCL', definition);
	const channel = new PinChannel(new Map([[0, sda], [1, scl]]), {
		pad: io => ({ high: false, low: io === 0 ? model.sdaLow : model.sclLow, pullUp: false, pullDown: false }),
		receive: (levels, _volts, _vdd, now) => {
			const { sdaLow, sclLow } = model;
			model.observe(now!, levels.get(0)!, levels.get(1)!);
			return sdaLow !== model.sdaLow || sclLow !== model.sclLow;
		},
	});
	bus.install(part.uid, {
		channel, ref: part.ref, labels: ['SDA', 'SCL'],
		supply: sensorSupply(part, definition, model),
		get next() { return model.next; },
		advance: us => model.environment.advance(us),
		sample: capture && ((now, net) => capture.sample(now, net.digital(sda), net.digital(scl))),
	});
	return { channel, ref: part.ref, model, wiring: model.wiring, sda, scl, inputs: model.inputs, environment: model.environment };
}

export function installSht31(models: ModelEnvironment, drivers: Map<string, DeviceDriver>) {
	if (drivers.has(sensor.id)) throw Error('重复的器件驱动 ' + sensor.id);
	models.registerDevice({ ...sensor, category: 'sensor' });
	// The assembler creates a fresh board for each preflight and each run.
	// Check all instances together, so address collisions are diagnosed once.
	const layouts = new WeakMap<RuntimeCircuit, Map<string, Wiring>>();
	function inspect({ board, part }: DeviceContext) {
		let layout = layouts.get(board);
		if (!layout) {
			const { supplyRoot: root, high, low } = resolveTopology(board, new Set(), models.targets);
			const sensors = board.sensors.filter(p => p.profile === sensor.id);
			const { devices, warnings } = sensorWiring({ ...board, sensors }, root, high, low, models.definition);
			board.warnings.push(...warnings);
			layout = devices;
			layouts.set(board, layout);
		}
		const wiring = layout.get(part.uid);
		if (!wiring) throw Error(part.uid + ' 缺少已核实的接线');
		return wiring;
	}
	drivers.set(sensor.id, {
		validate: inspect,
		install(context) {
			const { part, bus, mhz } = context;
			const wiring = inspect(context);
			const model = new Sht31(models.definition(part.profile), wiring, mhz);
			const { sda, scl } = bindSht31(bus, part, model, models.definition);
			return {
				set: (name, value) => typeof value === 'number' && model.set(name, value),
				observe: () => ({
					reads: model.reads, address: wiring.addr, sda, scl,
					inputs: Object.fromEntries(model.inputs.map(field => [field.name, field.value])),
				}),
			};
		},
	});
}
