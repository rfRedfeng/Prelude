// Host-independent models. Host adapters decide how to bind their pins and views.
import type { DeviceDriver, ModelEnvironment } from '../api/index.ts';
import { bh1750 } from './bh1750.ts';
import { bmp280 } from './bmp280.ts';
import { dht11 } from './dht11.ts';
import { l3gd20 } from './l3gd20.ts';
import { w25q32 } from './w25q32.ts';
import { installI2cSensors } from './i2c-sensors.ts';
import { installPinModules } from './pin-module.ts';
import { installDisplays } from './displays.ts';
import { installGenerator } from './signal-generator.ts';

export const i2cSensors = Object.freeze([bh1750, bmp280]);
export const pinSensors = Object.freeze([dht11, l3gd20]);
export const storageModules = Object.freeze([w25q32]);

export function storageModule(profile: string) {
	return storageModules.find(module => module.definition.id === profile);
}

export function installDevices(models: ModelEnvironment, drivers?: Map<string, DeviceDriver>) {
	installI2cSensors(models, i2cSensors, drivers);
	installPinModules(models, [...pinSensors, ...storageModules], drivers);
	installDisplays(models, drivers);
	installGenerator(models, drivers);
}
