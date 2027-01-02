import type { DeviceContext, DeviceDriver } from '../api/index.ts';
import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';
import type { ModelEnvironment } from '../registry/index.ts';
import type { Peripherals } from '../runtime/peripherals.ts';
import type { I2cTarget } from './i2c-target.ts';
import type { Wiring } from './wiring.ts';
import { resolveTopology } from '../circuit/topology.ts';
import { Environment } from './environment.ts';
import { sensorSupply } from './sensor-power.ts';
import { i2cTarget } from './i2c-target.ts';
import { i2cWiring, terminal } from './wiring.ts';

type Port = (role: string) => string;
type Input = (name: string) => number;

export interface SensorTarget extends I2cTarget {
	readonly reads: number;
	readonly next: number;
	readonly supplyUa?: number;
	update(now: number): void;
}

export interface I2cSensor {
	definition: Definition;
	address(port: Port, high: string, low: string): number;
	create(ticksPerUs: number, input: Input): SensorTarget;
}

export function sensorModule(id: string, manufacturer: string, mpn: string, address: number,
	roles: string[], inputs: Definition['inputs']): Definition {
	return {
		id,
		version: 1, category: 'sensor', driver: id,
		match: { manufacturer, mpn, footprint: 'virtual' },
		pins: roles.map((role, i) => ({ role, label: role, number: String(i + 1) })),
		bus: { kind: 'i2c', address }, inputs,
	};
}

export function bindI2cSensor(bus: Peripherals, part: RuntimePart, wiring: Wiring, mhz: number,
	sensor: I2cSensor, definition: (id: string) => Definition,
	capture?: { sample: (cycle: number, sda: boolean, scl: boolean) => void }) {
	const { inputs: fields } = sensor.definition;
	const inputs = fields.map(field => ({ ...field, value: field.initial }));
	const byName = new Map(inputs.map(field => [field.name, field]));
	function set(name: string, value: number) {
		const field = byName.get(name);
		if (!field || !Number.isFinite(value) || value < field.min || value > field.max) return false;
		field.value = value;
		return true;
	}
	const environment = new Environment(inputs, set);
	const target = sensor.create(mhz, name => byName.get(name)!.value);
	const sda = terminal(part, 'SDA', definition), scl = terminal(part, 'SCL', definition);
	const channel = i2cTarget(sda, scl, wiring.addr, target);
	bus.install(part.uid, {
		channel, ref: part.ref, labels: ['SDA', 'SCL'],
		supply: sensorSupply(part, definition, target),
		get next() { return target.next; },
		advance: us => environment.advance(us),
		observe: now => { target.update(now); return false; },
		sample: capture && ((now, net) => capture.sample(now, net.digital(sda), net.digital(scl))),
	});
	return { channel, wiring, inputs, environment, sda, scl, set, get reads() { return target.reads; } };
}

export function installI2cSensors(models: ModelEnvironment, sensors: readonly I2cSensor[], drivers?: Map<string, DeviceDriver>) {
	const packages = new Map(sensors.map(sensor => [sensor.definition.id, sensor]));
	const layouts = new WeakMap<RuntimeCircuit, Map<string, Wiring>>();
	function inspect({ board, part }: DeviceContext) {
		let layout = layouts.get(board);
		if (!layout) {
			const { supplyRoot: root, high, low } = resolveTopology(board, new Set(), models.targets);
			const { devices, warnings } = i2cWiring(board, board.sensors.filter(p => packages.has(p.profile)),
				root, high, low, models.definition, (p, port) => packages.get(p.profile)!.address(port, high, low));
			board.warnings.push(...warnings);
			layout = devices;
			layouts.set(board, layout);
		}
		const wiring = layout.get(part.uid);
		if (!wiring) throw new Error(part.ref + ' 缺少已核实的接线');
		return wiring;
	}
	for (const sensor of sensors) {
		const { definition } = sensor;
		models.registry.registerDriver(definition.driver, sensor.create);
		models.registerDevice(definition);
		drivers?.set(definition.id, {
			validate: inspect,
			install(context) {
				const { part, bus, mhz } = context;
				const wiring = inspect(context);
				const mounted = bindI2cSensor(bus, part, wiring, mhz, sensor, models.definition);
				return {
					set: (name, value) => typeof value === 'number' && mounted.set(name, value),
					observe: () => ({
						reads: mounted.reads, address: wiring.addr, sda: mounted.sda, scl: mounted.scl,
						inputs: Object.fromEntries(mounted.inputs.map(field => [field.name, field.value])),
					}),
				};
			},
		});
	}
}
