import type { DeviceDriver } from '../api/index.ts';
import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';
import type { Definition } from '../contracts/index.ts';
import type { ModelEnvironment } from '../registry/index.ts';
import type { PeripheralComponent, Peripherals } from '../runtime/peripherals.ts';
import type { PinChannel } from '../solver/pin-channel.ts';
import { resolveTopology } from '../circuit/topology.ts';
import { Environment } from './environment.ts';
import { sensorSupply } from './sensor-power.ts';
import { terminal } from './wiring.ts';

export interface PinModule {
	definition: Definition;
	lines: readonly string[];
	protocol: string;
	high?: readonly string[];
	pullUp?: string;
	create(port: (role: string) => string, mhz: number, input: (name: string) => number):
		PeripheralComponent & {
			channel: PinChannel;
			readonly reads: number;
			readonly supplyUa?: number;
			snapshot?: () => Record<string, unknown>;
			inspectPage?(address: number, lastProgram?: boolean): {
				address: number;
				bytes: number[];
				lastProgramAddress?: number;
				lastEraseAddress?: number;
			} | undefined;
		};
}

export function modulePins(roles: string[]) {
	return roles.map((role, i) => ({ role, label: role, number: String(i + 1) }));
}

export function checkPinModule(module: PinModule, board: RuntimeCircuit, part: RuntimePart,
	root: (net: string) => string, high: string, low: string, definition: ModelEnvironment['definition']) {
	const port = (role: string) => root(terminal(part, role, definition));
	if (port('VDD') !== high || port('GND') !== low || module.high?.some(role => port(role) !== high))
		throw new Error(`${part.ref} 请核对 3V3、GND${module.high ? ' 与 ' + module.high.join('、') : ''}`);
	const warnings = module.lines.filter(role => !board.controllers.some(c => [...c.gpio.values()]
		.some(net => root(net) === port(role)))).map(role => `${part.ref} ${role} 未直接连接主控引脚`);
	if (module.pullUp) {
		const node = port(module.pullUp);
		const pull = board.resistors.some(r => r.ohms && [root(r.nets[1]), root(r.nets[2])].includes(high)
			&& [root(r.nets[1]), root(r.nets[2])].includes(node));
		if (!pull) warnings.push(`${part.ref} ${module.pullUp} 缺少外部上拉电阻`);
	}
	return warnings;
}

export function mountPinModule(bus: Peripherals, part: RuntimePart, module: PinModule, mhz: number,
	definition: ModelEnvironment['definition']) {
	const port = (role: string) => terminal(part, role, definition);
	const inputs = module.definition.inputs.map(field => ({ ...field, value: field.initial }));
	const byName = new Map(inputs.map(field => [field.name, field]));
	function set(name: string, value: number) {
		const field = byName.get(name);
		if (!field || !Number.isFinite(value) || value < field.min || value > field.max) return false;
		field.value = value;
		return true;
	}
	const environment = new Environment(inputs, set);
	const component = module.create(port, mhz, name => byName.get(name)!.value);
	bus.install(part.uid, {
		ref: part.ref, channel: component.channel, labels: module.lines,
		supply: sensorSupply(part, definition, component),
		get next() { return component.next; },
		advance: us => environment.advance(us),
		observe: component.observe,
		stop: component.stop,
	});
	return {
		channel: component.channel, inputs, environment, set,
		get reads() { return component.reads; },
		...(component.inspectPage ? { inspectPage: component.inspectPage.bind(component) } : {}),
		snapshot: () => ({
			reads: component.reads,
			inputs: Object.fromEntries(inputs.map(field => [field.name, field.value])),
			...component.snapshot?.(),
		}),
	};
}

export function installPinModules(models: ModelEnvironment, modules: readonly PinModule[], drivers?: Map<string, DeviceDriver>) {
	models.registry.registerCategory('storage', { ports: ['VDD', 'GND'], view: 'original' });
	for (const module of modules) {
		const { definition } = module;
		models.registry.registerDriver(definition.driver, module.create);
		models.registerDevice(definition);
		drivers?.set(definition.id, {
			validate({ board, part }) {
				const { supplyRoot: root, high, low } = resolveTopology(board, new Set(), models.targets);
				board.warnings.push(...checkPinModule(module, board, part, root, high, low, models.definition));
			},
			install({ part, bus, mhz }) {
				const device = mountPinModule(bus, part, module, mhz, models.definition);
				return {
					set: (name, value) => typeof value === 'number' && device.set(name, value),
					observe: device.snapshot,
				};
			},
		});
	}
}
