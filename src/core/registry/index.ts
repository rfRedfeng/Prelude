import { standardRegistry, validate } from '../../sensor-sdk/index.mjs';
import type { Definition, EnginePackage, ProcessorPackage, Target } from '../contracts/index.ts';
import { isAssetId } from './resources.ts';
import { ProcessorEngines, Targets } from './targets.ts';

export * from '../contracts/index.ts';
export { createAssetReader } from './resources.ts';
export { ProcessorEngines, Targets };
export { installPassives } from './passives.ts';

// Both the EDA binding panel and headless discovery use these identity fields.
// No executable code, user firmware, or instance data crosses this boundary.
export function describeProcessor(device: Definition, target: Target) {
	const { mpn, lcsc, footprint } = device.match;
	return {
		mpn, footprint, ...(lcsc && { lcsc }), target: target.id, engine: target.engine,
		architecture: target.architecture, imageLimit: target.limit,
		...(target.sramBytes && { sramBytes: target.sramBytes }),
	};
}

// The sensor SDK constructs registration methods dynamically. Describe only the
// operations used by model packages, keeping driver-specific types at the consumer.
interface ModelRegistry {
	list: (type: 'device' | 'driver') => string[];
	get: {
		(type: 'device', id: string): Definition;
		(type: 'driver', id: string): unknown;
	};
	entries: (type: 'device') => [string, Definition][];
	registerDevice: (id: string, device: Definition) => void;
	registerDriver: (id: string, factory: (...args: never[]) => unknown) => void;
	registerCategory: (id: string, item: { ports: string[]; view: string }) => void;
}

// Each assembler owns an environment. No implicit component lookup in other sessions.
export function createEnvironment() {
	const bank = standardRegistry();
	const registry = bank as unknown as ModelRegistry;
	const processors = new ProcessorEngines();
	const targets = new Targets(processors);
	const installed = new Map<string, EnginePackage>();

	function registerDevice(device: Definition) {
		validate(device, bank);
		registry.registerDevice(device.id, device);
	}

	function describeEngine(id: string) {
		const pkg = installed.get(id);
		if (!pkg) return;
		return { id, api: pkg.api, timing: pkg.timing, assets: [...pkg.assets],
			capabilities: [...pkg.capabilities], limitations: [...pkg.limitations] };
	}

	function validateBackend(pkg: EnginePackage, targetId: string) {
		if (pkg.api !== 1 || !['functional', 'cycle'].includes(pkg.timing))
			throw Error('主控接口版本或计时类型不兼容');
		if (![pkg.assets, pkg.capabilities, pkg.limitations].every(list =>
			Array.isArray(list) && list.every(s => typeof s === 'string' && s.trim()) && new Set(list).size === list.length)
			|| !pkg.capabilities.length || !pkg.assets.every(isAssetId))
			throw Error('主控能力或资源声明无效');
		processors.check(pkg.engine);
		if (!pkg.engine.supports(targetId))
			throw Error('引擎不支持声明的芯片');
	}

	// Multiple implementations of one target may coexist. The caller selects by UID.
	function installBackend(profile: string, pkg: EnginePackage) {
		validateBackend(pkg, targets.get(profile).id);
		commitBackend(pkg);
	}

	function commitBackend(pkg: EnginePackage) {
		const { engine } = pkg;
		const files = new Set(pkg.assets);
		processors.register({
			id: engine.id,
			supports: id => engine.supports(id),
			boot: (id, image, read) => engine.boot(id, image, name => {
				if (!files.has(name)) throw Error('未声明的内核资源 ' + name);
				return read(name);
			}),
		});
		installed.set(engine.id, { ...pkg, assets: [...files], capabilities: [...pkg.capabilities], limitations: [...pkg.limitations] });
	}

	function installProcessor({ device, target, backend }: ProcessorPackage) {
		if (target.engine !== backend.engine.id) throw Error('默认引擎不匹配');
		validateBackend(backend, target.id);
		addProfile(device, target);
		commitBackend(backend);
	}

	// A second package or a virtual adapter reuses the already installed CPU.
	function installProfile(device: Definition, target: Target) {
		processors.get(target.engine, target.id);
		addProfile(device, target);
	}

	function addProfile(device: Definition, target: Target) {
		if (device.category !== 'mcu' || device.bus.kind !== 'pins' || device.driver === '')
			throw Error('主控描述与默认引擎不匹配');
		targets.check(device.id, target);
		const pins = new Map(device.pins.map(p => [p.role, Number(p.number)]));
		const supply = [...target.power, ...target.ground, ...(target.optionalGround ?? [])];
		const validPin = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= device.pins.length;
		if (!target.power.length || !target.ground.length || !target.terminals.size
			|| device.pins.some(p => !validPin(Number(p.number)) || p.number !== String(Number(p.number)))
			|| !supply.every(validPin) || new Set(supply).size !== supply.length
			|| [...target.terminals.keys()].some(role => !pins.has(role) || supply.includes(pins.get(role)!)))
			throw Error('引脚、电源域或镜像容量无效');
		if (registry.list('driver').includes(device.driver) || registry.list('device').includes(device.id))
			throw Error('重复的主控驱动或器件');
		registerDevice(device);
		registry.registerDriver(device.driver, () => { throw Error(target.label + ' 需要逐引脚仿真引擎'); });
		targets.register(device.id, target);
	}

	return {
		registry, targets, processors, registerDevice,
		definition: (id: string) => registry.get('device', id),
		installProcessor, installProfile, installBackend, describeEngine,
	};
}

export type ModelEnvironment = ReturnType<typeof createEnvironment>;
