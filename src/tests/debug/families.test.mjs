import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { connect, root, json } from '../parity/client.mjs';
import { stModels, inspectSt } from '../../kernel/families/st.ts';
import { espModels, inspectEsp } from '../../kernel/families/esp.ts';
import { readFileSync } from 'node:fs';

const directory = join(root, 'lab/debug-engines');
const data = key => ({ circuit: json('lab/debug-engines/' + key + '.json'), assets: json('lab/debug-engines/' + key + '.assets.json') });
const image = key => readFileSync(join(directory, key + '.bin'));

for (const family of ['f1', 'f4']) {
  const models = stModels.filter(m => m.key.startsWith(family));
  test(family + ' · ' + models.length + ' 款芯片分别编译，真实 MCP 复核栈顶、单步、GPIO 与回读', async t => {
    assert.ok(models.length > 80);
    const { call } = await connect(t, directory);
    for (const model of models) {
      const { key, id, bytes } = model;
      const { sessionId, controllers } = await call('cosim_debug_start', data(key));
      assert.equal(controllers[0].target, id, key);
      assert.equal(controllers[0].debug.ram.length, bytes, key);
      const q = { sessionId, uid: 'U1' };
      const sp = 0x20000000 + bytes;
      const reset = await call('cosim_debug_inspect', q);
      assert.equal(reset.debug.registers.SP, sp, key);
      assert.equal(reset.debug.pc, 0x08000008, key);
      assert.equal((await call('cosim_debug_step', q)).progress.executed, 1, key);
      for (const [closed, timeUs] of [[false, 20], [true, 40], [false, 60]]) {
        await call('cosim_debug_input', { sessionId, input: { uid: 'SW1', name: 'closed', value: closed } });
        await call('cosim_debug_advance', { sessionId, timeUs });
        const sample = await call('cosim_debug_inspect', { ...q, address: sp - 4, length: 4 });
        assert.equal(Buffer.from(sample.debug.memory.bytes).readUInt32LE(), Number.parseInt(key, 36), key);
        assert.equal(sample.debug.registers['GPIOA.IDR'] & 1, Number(closed), key);
        assert.equal(sample.debug.registers['GPIOA.ODR'] & 32, closed ? 32 : 0, key);
        assert.ok(Math.abs(sample.currentsMA.D1 - (closed ? 3.514 : 0)) < 0.005, key);
      }
      const bad = image(key);
      bad.writeUInt32LE(sp + 8);
      assert.throws(() => inspectSt(model, bad), /SRAM/);
      assert.throws(() => inspectSt(model, new Uint8Array(model.flash + 1)), /Flash/);
      assert.equal((await call('cosim_debug_stop', { sessionId })).stopped, true, key);
    }
  });
}

for (const model of espModels) test(model.name + ' · 独立 ROM、匹配固件与控制台输出', async t => {
  const { key, id, cores } = model;
  const { call } = await connect(t, directory);
  const { sessionId, controllers } = await call('cosim_debug_start', data(key));
  const q = { sessionId, uid: 'U1' };
  const info = controllers[0];
  assert.equal(info.target, id);
  assert.equal(info.debug.coreCount, cores);
  const before = await call('cosim_debug_inspect', { ...q, address: info.debug.ram.start });
  assert.equal(before.debug.memory.bytes.length, 16);
  const step = await call('cosim_debug_step', q);
  assert.equal(step.progress.executed, 1);
  assert.notEqual(before.debug.pc, step.debug.pc);
  await call('cosim_debug_advance', { sessionId, timeUs: 55000 });
  for (let core = 0; core < cores; core++) {
    const after = await call('cosim_debug_inspect', { ...q, core, address: info.debug.ram.start + info.debug.ram.length - 16 });
    assert.equal(after.timeUs, 55000);
    assert.match(after.uart, /Hello world/);
    assert.equal(after.debug.core, core);
    if (!core || ['classic', 's31', 'p4rev3'].includes(key)) assert.ok(after.debug.retired > 1000);
    if (key === 'p4rev3') assert.match(after.uart, /silicon revision v3\.1/);
    if (key === 'p4' && core === 1) assert.equal(after.debug.state, 'reset');
  }
  await call('cosim_debug_stop', { sessionId });
  const wrong = image(key);
  wrong[model.boot + 12] ^= 1;
  assert.throws(() => inspectEsp(model, wrong), /不匹配/);
  const wrongApp = image(key);
  wrongApp[0x1000c] ^= 1;
  assert.throws(() => inspectEsp(model, wrongApp), /不匹配/);
});

test('ESP32-P4 两代同一 chip ID，拒绝不兼容的引导程序和混用的应用分区', () => {
  for (const [key, other] of [['p4', 'p4rev3'], ['p4rev3', 'p4']]) {
    const model = espModels.find(m => m.key === key);
    const foreign = image(other);
    assert.throws(() => inspectEsp(model, foreign), /硅版本与引导程序不匹配/);
    const mixed = Buffer.concat([image(key).subarray(0, 0x10000), foreign.subarray(0x10000)]);
    assert.throws(() => inspectEsp(model, mixed), /硅版本与应用程序不匹配/);
  }
});
