// Only trusted host code installs packages. Neither drawings nor run files select modules.
import { createAssembler, createEnvironment, installPassives, nodal } from '../core/api/index.ts';
import { installSTM32 } from '../kernel/stm32-install.ts';
import { installGenerator } from '../core/devices/signal-generator.ts';
import { installDisplays } from '../core/devices/displays.ts';
import { dht11 } from '../core/devices/dht11.ts';
import { l3gd20 } from '../core/devices/l3gd20.ts';
import { w25q32 } from '../core/devices/w25q32.ts';
import { installPinModules } from '../core/devices/pin-module.ts';
import { bh1750 } from '../core/devices/bh1750.ts';
import { bmp280 } from '../core/devices/bmp280.ts';
import { installI2cSensors } from '../core/devices/i2c-sensors.ts';
import { installSht31 } from '../core/devices/sht31.ts';
import { installEsp } from '../kernel/esp/index.ts';
import { installUart } from '../adapters/transport/uart.ts';

export function createHost() {
  const models = createEnvironment();
  const drivers = new Map();
  installPassives(models);
  const { errorInterrupts } = installSTM32(models);
  installEsp(models);
  installSht31(models, drivers);
  installI2cSensors(models, [bh1750, bmp280], drivers);
  installPinModules(models, [dht11, l3gd20, w25q32], drivers);
  installDisplays(models, drivers);
  installGenerator(models, drivers);
  installUart(models, drivers);
  return { models, drivers, errorInterrupts, solver: nodal,
    app: createAssembler({ models, drivers, solver: nodal.create }) };
}
