import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { connect, json, root } from '../parity/client.mjs';

const data = name => ({
  circuit: json('lab/debug-engines/' + name + '.json'),
  assets: json('lab/debug-engines/' + name + '.assets.json'),
});
const debuggerFor = t => connect(t, join(root, 'lab/debug-engines'));

for (const [name, reset, first, register] of [
  ['f103', 0x0800039c, 0x08000398, 'R0'], ['f429', 0x08000030, 0x08000032, 'R0'],
  ['c3', 0x40000000, 0x40001e90, 'X31'], ['s3', 0x40000400, 0x40000454, 'A15'],
]) test(name + ' · 真正的 stdio 连接，从复位单步并读取同一实例', async t => {
  const { call } = await debuggerFor(t);
  const { sessionId, controllers: [cpu] } = await call('cosim_debug_start', data(name));
  const q = { sessionId, uid: cpu.uid };
  const { ram, coreCount, pcAlignment } = cpu.debug;
  assert.equal(coreCount, name === 's3' ? 2 : 1);
  assert.equal(pcAlignment, name === 's3' ? 1 : 2);
  await call('cosim_debug_start', data(name), 'debug_active');
  await call('cosim_debug_inspect', { ...q, core: coreCount }, 'invalid_input');
  await call('cosim_debug_step', { ...q, core: -1 }, 'invalid_input');
  await call('cosim_debug_inspect', { ...q, address: 0x40010000 }, 'runtime_error');
  await call('cosim_debug_inspect', { ...q, address: ram.start + ram.length - 1, length: 2 }, 'runtime_error');
  const read = { ...q, address: ram.start };
  const before = await call('cosim_debug_inspect', read);
  assert.deepEqual(await call('cosim_debug_inspect', read), before);
  assert.equal(before.debug.memory.bytes.length, 16);
  assert.equal(before.debug.pc, reset);
  assert.ok(Number.isInteger(before.debug.registers[register]));
  if (pcAlignment === 2) await call('cosim_debug_run_to', { ...q, address: first + 1 }, 'invalid_input');
  const after = await call('cosim_debug_step', q);
  assert.equal(after.progress.executed, 1);
  assert.equal(after.debug.pc, first);
  assert.equal(after.debug.retired, 1);
  const here = await call('cosim_debug_run_to', { ...q, address: first });
  assert.equal(here.progress.reached, true);
  assert.equal(here.timeUs, after.timeUs);
  if (name === 's3') {
    const odd = await call('cosim_debug_run_to', { ...q, address: 0x40000457 });
    assert.equal(odd.progress.executed, 1);
    assert.ok(odd.progress.reached);
    const other = { ...q, core: 1 };
    const held = await call('cosim_debug_run_to', { ...other, address: reset, maxSteps: 1 });
    assert.equal(held.debug.state, 'held');
    assert.equal(held.progress.reached, false);
    assert.equal(held.progress.executed, 0);
    await call('cosim_debug_advance', { sessionId, timeUs: 10000 });
    const a = await call('cosim_debug_inspect', q);
    const b = await call('cosim_debug_inspect', other);
    assert.equal(a.timeUs, b.timeUs);
    assert.ok(b.debug.retired > 0);
    assert.notEqual(a.debug.pc, b.debug.pc);
    assert.notEqual(a.debug.registers.SP, b.debug.registers.SP);
    const moved = await call('cosim_debug_step', other);
    assert.equal(moved.debug.retired, b.debug.retired + 1);
    assert.equal(moved.timeUs, (await call('cosim_debug_inspect', q)).timeUs);
  }
  if (name === 'f429') {
    const svc = await call('cosim_debug_run_to', { ...q, address: 0x08000066 });
    assert.ok(svc.progress.reached);
    const memory = await call('cosim_debug_inspect', { ...q, address: 0x20000040, length: 4 });
    assert.deepEqual(memory.debug.memory.bytes, [46, 0, 0, 0]);
    assert.equal((await call('cosim_debug_step', q)).debug.registers.IPSR, 11);
  } else {
    for (const [value, timeUs, lit] of [[30, 200000, true], [29, 400000, true], [28, 600000, false]]) {
      await call('cosim_debug_input', { sessionId, input: { uid: 'U2', name: 'temperature', value } });
      await call('cosim_debug_advance', { sessionId, timeUs });
      const sample = await call('cosim_debug_inspect', q);
      assert.equal(sample.currentsMA.D1 > 1, lit);
      if (name === 'c3' && value === 30) {
        assert.equal(sample.debug.state, 'waiting');
        assert.equal((await call('cosim_debug_step', q)).progress.executed, 0);
      }
    }
  }
  assert.equal((await call('cosim_debug_stop', { sessionId })).stopped, true);
  await call('cosim_debug_step', q, 'unknown_session');
});

test('双主控同时前进，断开会话不泄漏状态', async t => {
  const { call } = await debuggerFor(t);
  const { sessionId } = await call('cosim_debug_start', data('dual'));
  const a = await call('cosim_debug_step', { sessionId, uid: 'U9' });
  const b = await call('cosim_debug_inspect', { sessionId, uid: 'IC8' });
  assert.equal(a.timeUs, b.timeUs);
  assert.equal(b.debug.retired, 1);
  const another = await debuggerFor(t);
  await another.call('cosim_debug_step', { sessionId, uid: 'U9' }, 'unknown_session');
  await call('cosim_debug_stop', { sessionId });
  const next = await call('cosim_debug_start', data('c3'));
  assert.notEqual(next.sessionId, sessionId);
  assert.equal(next.timeUs, 0);
  await call('cosim_debug_step', { sessionId, uid: 'U1' }, 'unknown_session');
});

test('旧版 F103 没有调试导出时仍保留电路观测', async t => {
  const { call } = await connect(t);
  const { sessionId, controllers } = await call('cosim_debug_start', {
    circuit: json('core/circuit/examples/thermal.json'), assets: json('examples/verification/thermal.assets.json'),
  });
  assert.equal(controllers[0].debug, null);
  await call('cosim_debug_step', { sessionId, uid: 'U1' }, 'unsupported_debug');
  await call('cosim_debug_advance', { sessionId, timeUs: 1000 });
  assert.equal((await call('cosim_debug_inspect', { sessionId, uid: 'U1' })).debug, null);
});

test('没有 structuredClone 的桌面脚本中，读取设备快照仍不会改写运行时', async t => {
  const { createHost } = await import('../../cli/assembly.mjs');
  const { experiment } = await import('../../cli/input.mjs');
  const session = await createHost().app.createSession(experiment(data('s3'), join(root, 'lab/debug-engines')));
  t.after(() => session.stop());
  const original = globalThis.structuredClone;
  const before = session.observe();
  try {
    globalThis.structuredClone = undefined;
    const first = session.observe();
    assert.deepEqual(first.devices, before.devices);
    first.devices.U2.inputs.temperature = -99;
    assert.deepEqual(session.observe().devices, before.devices);
  } finally { globalThis.structuredClone = original; }
});
