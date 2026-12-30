// Only trusted host code installs packages. Neither drawings nor run files select modules.
import { createAssembler, createEnvironment, installPassives, nodal } from '../core/api/index.ts';
import { installF429 } from '../kernel/stm32f4/index.ts';
import { installF103 } from '../kernel/stm32f1/hal/index.ts';
import { halEngine, i2cErrorIrq } from '../kernel/stm32f1/hal/chip.ts';
import { installDisplays } from '../core/devices/displays.ts';
import { installSht31 } from '../core/devices/sht31.ts';
import { installEsp } from '../kernel/esp/index.ts';
import { installUart } from '../adapters/transport/uart.ts';

export function createHost() {
  const models = createEnvironment();
  const drivers = new Map();
  installPassives(models);
  installF103(models);
  installF429(models);
  installEsp(models);
  installSht31(models, drivers);
  installDisplays(models, drivers);
  installUart(models, drivers);
  // Only modeled error sources qualify as communication fault evidence.
  const errorInterrupts = new Map([[halEngine.id, [i2cErrorIrq]]]);
  return { models, drivers, errorInterrupts, solver: nodal,
    app: createAssembler({ models, drivers, solver: nodal.create }) };
}
