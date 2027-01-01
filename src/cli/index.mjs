import { describeProcessor } from '../core/api/index.ts';
import { machines } from '../kernel/stm32/machine/st.ts';
import { stModels } from '../kernel/families/st.ts';
import { espBusScope } from '../kernel/ESP/peripherals.ts';
import { espModels, espPins } from '../kernel/ESP/esp.ts';
import { createHost } from './assembly.mjs';
import { experiment, fail, validateSteps } from './input.mjs';

export { diagnostic, load, validateSteps } from './input.mjs';

export function capabilities({ models, solver, errorInterrupts } = createHost()) {
  const engines = new Map();
  const devices = models.registry.entries('device').map(([id, def]) => {
    const entry = { id, version: def.version, category: def.category };
    if (def.category === 'mcu') {
      const target = models.targets.get(id);
      Object.assign(entry, describeProcessor(def, target));
      engines.set(target.engine, { ...models.describeEngine(target.engine),
        errorInterrupts: errorInterrupts.get(target.engine) ?? [] });
    }
    return entry;
  });
  return { version: 1, offline: true, solver: { id: solver.id, version: solver.version },
    devices, engines: [...engines.values()],
    experimental: {
      stm32Machine: { targets: Object.keys(machines).map(key => key + '.soc'), scope: '上游整机、GPIO、HCLK、主核单步与 SRAM' },
      stm32: { targets: stModels.map(m => m.id), scope: 'CPU、内部 SRAM、GPIO A/B/C 子集' },
      esp32: { targets: espModels.map(m => m.id), scope: 'ROM 启动、寄存器、内部 RAM、UART0 控制台、' + espBusScope + '、软件 I²C 和 SPI',
        gpio: Object.fromEntries(espModels.map(m => [m.id, espPins(m)])) },
    } };
}

export async function validate(data, { root } = {}) {
  const { app } = createHost(data);
  return app.validate(experiment(data, root));
}

// Keep the step executor shared by CLI and verification hosts. It returns
// observations only; asserting product behaviour belongs to the verifier.
export async function execute(data, { root, budget, sessionOptions, host = createHost(data) } = {}) {
  const steps = validateSteps(data.case);
  const { app } = host;
  const session = await app.createSession(experiment(data, root), sessionOptions);
  const samples = [];
  let initial;
  try {
    initial = session.observe();
    for (const [index, step] of steps.entries()) {
      for (const [i, input] of step.inputs.entries()) {
        try { session.setInput(input); }
        catch (error) { fail('invalid_input', 'case.steps[' + index + '].inputs[' + i + ']', error.message); }
      }
      session.advanceTo(step.timeUs, budget);
      const sample = session.observe(step.memory);
      if (sample.timeUs !== step.timeUs)
        fail('clock', 'case.steps[' + index + ']', '未到达目标采样时刻');
      samples.push(sample);
    }
  } finally {
    session.stop();
  }
  if (!session.stopped) fail('stop', 'session', '无法确认会话已停止');
  return { initial, samples, stopped: session.stopped };
}
