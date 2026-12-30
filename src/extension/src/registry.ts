import type { Cpu } from './session.ts';
import { installGenerator } from '../../core/devices/signal-generator.ts';
import { installDisplays } from '../../core/devices/displays.ts';
import { createSerialPins } from '../../core/devices/serial-device.ts';
import { mqtt, com } from '../../adapters/transport/profiles.ts';
import sensor from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };
import type { Definition } from '../../kernel/sdk.ts';
import { legacyEnvironment, installPassives } from '../../kernel/sdk.ts';
import { createSensor } from './sensor.ts';
import { c3Module as chip, pinEngines, s3Adapter } from './signals/esp-profiles.ts';
import { dht11 } from '../../core/devices/dht11.ts';
import { l3gd20 } from '../../core/devices/l3gd20.ts';
import { w25q32 } from '../../core/devices/w25q32.ts';
import { installPinModules } from '../../core/devices/pin-module.ts';
import { bh1750 } from '../../core/devices/bh1750.ts';
import { bmp280 } from '../../core/devices/bmp280.ts';
import { installI2cSensors } from '../../core/devices/i2c-sensors.ts';
import { i2cSensorAdapter, pinSensorAdapter } from './signals/sensor-adapter.ts';
import { sht31Adapter } from './signals/sht31.ts';

export type { Definition };
interface Body { uuid: string; deviceUuid?: string; value?: string; supply?: boolean }
interface Model {
	set: (key: string, value: number) => void;
	transact: (event: object) => { closed: boolean; brightness: number; ohms: number; farads: number; beta: number };
}
interface Registry {
	list: (type: 'device' | 'driver') => string[];
	get: {
		(type: 'device', id: string): Definition;
		(type: 'view', id: string): Body;
		(type: 'driver', id: string): (def: Definition, layout?: object) => Model;
	};
	entries: (type: 'device') => [string, Definition][];
	registerCategory: (id: string, item: { ports: string[]; view: string }) => void;
	registerDriver: (id: string, factory: typeof createCpu | typeof createSensor | typeof createSerialPins) => void;
	registerView: (id: string, entry: Body & { plan: () => Body }) => void;
}
export const registry = legacyEnvironment.registry as unknown as Registry;
export const { registerDevice: register, definition } = legacyEnvironment;
export const body = (id: string) => registry.get('view', `eda.${id}`);

function native(id: string, entry: Body) {
	registry.registerView(`eda.${id}`, { ...entry, plan: () => entry });
}
native('LED', { uuid: 'cab6dd1539ed49678b57e251221004ac' });
native('SW', { uuid: '98b214c34f07462db36349d7c346c001' });
native('R', { uuid: '4aba7f4f4a794515b9bc1305a186d3ae', value: 'Value' });
native('V', { uuid: '874ecc99edc643edb4368b2c82d3600e', value: 'Voltage[V]', supply: true });
native('G', { uuid: 'b40dc5920ed244df9080669db0512e20', supply: true });
// The system library device is placed by its catalog ID. The resulting
// project instance carries a separate, stable Sim Model ID for the exporter.
native('logicProbe', { deviceUuid: '451cd16ec75c4645a07ccb162c247728', uuid: '1601d6195d2b4eafa8c0f3eb8f09ecd0' });
native('oscilloscope', { uuid: '52935853f3484bcfb38c32f8cb265b2d' });
native('meterGround', { uuid: 'd7342c605c3e490394b955d1289b7e9e' });
native('probe', { uuid: 'cd4c59e4d3e74c7eb1b10d92dd060a51' });

const createCpu = (Backend: new (chip: 'esp32c3') => Cpu) => new Backend('esp32c3');
registry.registerDriver(chip.driver, createCpu);
registry.registerDriver(sensor.driver, createSensor);
const sensorAdapters = new Map([[sht31Adapter.profile, sht31Adapter]]);
if (pinEngines) {
	installI2cSensors(legacyEnvironment, [bh1750, bmp280]);
	installPinModules(legacyEnvironment, [dht11, l3gd20, w25q32]);
	for (const adapter of [i2cSensorAdapter(bh1750), i2cSensorAdapter(bmp280), pinSensorAdapter(dht11), pinSensorAdapter(l3gd20)])
		sensorAdapters.set(adapter.profile, adapter);
}
export function sensorAdapter(profile: string) {
	const adapter = sensorAdapters.get(profile);
	if (!adapter)
		throw new Error(`未注册传感器接线与装配方式 ${profile}`);
	return adapter;
}
// The same bus descriptor is used to report routed pins and to explain
// unresolved terminals. A display does not supply sensor inputs or captures.
const displayBus = { protocol: 'I²C', lines: ['SDA', 'SCL'] as const };
export function busAdapter(profile: string) {
	const spec = definition(profile);
	if (spec.category === 'storage')
		return w25q32;
	if (spec.category === 'display' && spec.bus.kind === 'i2c')
		return displayBus;
	return sensorAdapter(profile);
}
export function cpuFactory(id: string) {
	return registry.get('driver', definition(id).driver) as unknown as typeof createCpu;
}
export function sensorFactory(id: string) {
	return registry.get('driver', definition(id).driver) as unknown as typeof createSensor;
}
register(chip);
if (pinEngines) {
	installDisplays(legacyEnvironment);
	installGenerator(legacyEnvironment);
}
if (pinEngines)
	register(s3Adapter);
register({ ...sensor, category: 'sensor' });

// A static binding never creates a network client. The running simulation
// owns the UART transceiver, its baud rate and its per-instance session.
export const mqttProfile = mqtt.id;
export const comProfile = com.id;
export const isSerialProfile = (profile: string) => profile === mqttProfile || profile === comProfile;
registry.registerDriver(mqtt.driver, createSerialPins);
register(mqtt);
register(com);
export function serialPins(part: { profile: string; nets: string[] }) {
	if (!isSerialProfile(part.profile))
		throw new Error('请选择串口连接器');
	const def = definition(part.profile);
	const create = registry.get('driver', def.driver) as unknown as typeof createSerialPins;
	return create(def, part.nets);
}
export function mqttPins(part: { profile: string; nets: string[] }) {
	if (part.profile !== mqttProfile)
		throw new Error('请选择串口 MQTT 连接器');
	return serialPins(part);
}

installPassives(legacyEnvironment);

export function resolve(props: Record<string, string>, warnings: string[]) {
	const lcsc = props['Supplier Part']?.trim();
	const mpn = props['Manufacturer Part']?.trim();
	const entries = registry.entries('device').map(([, def]) => def).filter(({ match }) => match.footprint !== 'virtual' && ((lcsc && match.lcsc === lcsc) || (mpn && match.mpn === mpn)));
	const def = entries[0];
	if (entries.length > 1 || (def && ((lcsc && def.match.lcsc !== lcsc) || (mpn && def.match.mpn !== mpn))))
		throw new Error(`料号与型号冲突 ${lcsc} / ${mpn}`);
	if (!def && /^C\d+$/i.test(props.Designator) && props.Value) {
		warnings.push(`${props.Designator} 按位号和标称容量近似为理想电容`);
		return definition('generic.capacitor');
	}
	if (!def && /^R\d+$/i.test(props.Designator) && props.Value) {
		warnings.push(`${props.Designator} 按位号和阻值推断为电阻`);
		return definition('generic.resistor');
	}
	if (!def)
		throw new Error(`缺模型 ${[lcsc, mpn].filter(Boolean).join(' / ')}`);
	const manufacturer = props.Manufacturer?.split('(')[0].trim().toLowerCase();
	if ((props.FootprintName && def.match.footprint !== props.FootprintName) || (manufacturer && manufacturer !== def.match.manufacturer.toLowerCase()))
		throw new Error('封装或制造商与注册型号冲突');
	registry.get('driver', def.driver);
	return def;
}

export function deviceModel(id: string, nets?: string[]) {
	const def = definition(id);
	return registry.get('driver', def.driver)(def, { pins: def.pins.map(p => ({ role: p.role, net: nets?.[Number(p.number)] })) });
}
