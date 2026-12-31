// Only trusted host code installs packages. Neither drawings nor run files select modules.
import { createAssembler, createEnvironment, installPassives, nodal } from '../core/api/index.ts';
import { installSTM32 } from '../kernel/stm32/install.ts';
import { installFamilies } from '../kernel/families/index.ts';
import { installDevices } from '../core/devices/catalogue.ts';
import { installSht31 } from '../core/devices/sht31.ts';
import { installEsp } from '../kernel/ESP/index.ts';
import { installUart } from '../adapters/transport/uart.ts';

// Overrides are trusted host functions. Never accept executable modules from CircuitIR.
export function createHost(data, {
  solver = nodal, stm32 = installSTM32, esp = installEsp,
  families = installFamilies, devices = installDevices,
} = {}) {
  const models = createEnvironment();
  const drivers = new Map();
  installPassives(models);
  const { errorInterrupts } = stm32(models);
  esp(models);
  const bindings = data?.assets?.firmware;
  if (Array.isArray(bindings)) families(models, new Set(bindings.map(b => b?.target)));
  installSht31(models, drivers);
  devices(models, drivers);
  installUart(models, drivers);
  return { models, drivers, errorInterrupts, solver,
    app: createAssembler({ models, drivers, solver: solver.create }) };
}
