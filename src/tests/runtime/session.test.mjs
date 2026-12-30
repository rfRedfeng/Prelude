import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createEnvironment, createAssembler, installPassives, createAssetReader } from '../../core/api/index.ts';
import { hardware } from '../../kernel/stm32f1/hal/index.ts';
import { stm32f103 } from '../../kernel/stm32f1/index.ts';
import { compare } from '../baseline/judge.mjs';

const root = new URL('../../', import.meta.url);
const read = file => readFile(new URL(file, root));
const json = async file => JSON.parse(await read(file));
const source = await json('core/circuit/examples/button.json');
const cases = await json('examples/baseline/button/cases.json');
const { resources } = await json('examples/baseline/versions.json');
const paths = { 'button.bin': 'button.bin', 'stm32f1.wasm': 'stm32f1.wasm', 'stm32f103.wasm': 'hal/stm32f103.wasm' };
const asset = createAssetReader(Object.entries(paths).map(([id, path]) => ({ id, sha256: resources[path] })),
  async file => read('lab/stm32-f1/' + paths[file]));
const firmware = [{ uid: 'U1', target: 'stm32f103c8', engine: 'stm32f1.hsi8', asset: 'button.bin' }];
const experiment = { circuit: source, firmware, asset };
const models = createEnvironment();
installPassives(models);
models.installProcessor(hardware());
const app = createAssembler({ models });
const press = { uid: 'SW1', name: 'closed', value: true };

test('K01 按键实验 · 两种主控后端独立回放，不依赖插件或图元', async () => {
  const { instantiate } = await import('../../lab/stm32-f1/instantiate.mjs');
  const gpio = stm32f103(instantiate);
  models.installBackend(gpio.device.id, gpio.backend);
  for (const scenario of cases.cases.filter(c => c.steps)) {
    const circuit = structuredClone(source);
    if (scenario.nets) circuit.parts.find(p => p.uid === 'SW1').terminals.B = scenario.nets['SW1.3'];
    if (scenario.loadOhm) circuit.parts.find(p => p.uid === 'R1').ohms = scenario.loadOhm;
    const spec = { ...scenario, ports: cases.ports };
    async function replay(engine, count) {
      const session = await app.createSession({ circuit, asset, firmware: [{ ...firmware[0], engine }] });
      let target = 0;
      try {
        return spec.steps.map(step => {
          session.setInput({ ...press, value: step.SW1 });
          for (let i = 0; i < count; i++) session.advanceTo(target += step.us / count);
          const sample = session.observe();
          const ports = sample.controllers.U1.ports;
          return { us: sample.timeUs, mA: sample.currentsMA.D1, ports: { PA0: ports[0], PA5: ports[5] } };
        });
      } finally { session.stop(); }
    }
    const whole = await replay(cases.engine, 1);
    compare(spec, whole, await replay(cases.engine, 4));
    compare(spec, whole, await replay(firmware[0].engine, 1));
  }
});

test('同一装配器可同时运行两个会话，观测为独立快照，可换阻和重复停止', async t => {
  const a = await app.createSession(experiment);
  t.after(a.stop);
  const b = await app.createSession(experiment);
  t.after(b.stop);
  a.setInput(press);
  a.advanceTo(80);
  b.advanceTo(40);
  const observed = a.observe();
  assert.equal(observed.timeUs, 80);
  assert.ok(observed.currentsMA.D1 > 3.5);
  assert.equal(b.observe().currentsMA.D1, 0);
  observed.controllers.U1.ports[5].volts = 0;
  assert.ok(a.observe().controllers.U1.ports[5].volts > 3);
  assert.equal(a.observe().timeUs, 80);
  a.setInput({ uid: 'R1', name: 'ohms', value: 1000 });
  a.advanceTo(120);
  assert.ok(Math.abs(a.observe().currentsMA.D1 - 1.25) < 0.000001);
  assert.throws(() => a.advanceTo(40), /目标时刻/);
  a.stop(); a.stop();
  assert.equal(a.stopped, true);
  assert.throws(() => a.observe(), /停止/);
  b.advanceTo(120);
  assert.equal(b.observe().timeUs, 120);
});

test('拒绝丢失的模型、重复绑定、错误资源和镜像，不启动会话', async () => {
  await assert.rejects(app.validate({ ...experiment, firmware: [...firmware, ...firmware] }), /重复/);
  await assert.rejects(app.validate({ ...experiment, asset: async () => new Uint8Array() }), /缺少资源/);
  await assert.rejects(app.validate({ ...experiment, asset: async () => new Uint8Array(42) }), /栈顶|向量/);
  const circuit = await json('core/circuit/examples/thermal.json');
  await assert.rejects(app.validate({ ...experiment, circuit }), e => e.code === 'missing_model');
});

test('取消、超出事件预算和求解器装配失败均释放已安装的设备', async () => {
  let stops = 0;
  const recorder = { observe() {}, stop() { ++stops; } };
  const a = await app.createSession(experiment, { recorder });
  assert.throws(() => a.advanceTo(100, { cancelled: () => true }), /取消/);
  assert.ok(a.stopped);
  const b = await app.createSession(experiment, { recorder });
  assert.throws(() => b.advanceTo(100000, { maxEvents: 1 }), /预算/);
  assert.ok(b.stopped);
  const fail = createAssembler({ models, solver: () => { throw Error('solver failed'); } });
  await assert.rejects(fail.createSession(experiment, { recorder }), /solver failed/);
  assert.equal(stops, 3);
});
