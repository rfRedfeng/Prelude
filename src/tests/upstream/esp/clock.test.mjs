import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { join } from 'node:path';
import { connect, json, root, temporary } from '../../parity/client.mjs';

function fixture(key) {
  const path = 'lab/debug-engines/' + key;
  return { circuit: json(path + '.json'), assets: json(path + '.assets.json') };
}

test('MCP · 时间戳属于本实例，只有提供 HCLK 的整机报告总线频率', async t => {
  const { call } = await connect(t, join(root, 'lab/debug-engines'));
  for (const [key, ticksPerUs, hclkHz] of [
    ['c3', 160], ['s3', 240], ['classic', 240], ['c5', 240], ['c6', 160],
    ['p4', 360], ['p4rev3', 360], ['s31', 320],
    ['f103', 8], ['f429', 720], ['f103cb', 8], ['f411ce', 16],
    ['soc-f103c8', 1000, 8_000_000], ['soc-f411', 1000, 16_000_000],
  ]) {
    const { sessionId, controllers: [cpu] } = await call('cosim_debug_start', fixture(key));
    const q = { sessionId, uid: cpu.uid };
    function verify(sample, timeUs) {
      const { clock, registers } = sample.debug;
      const expected = { ticksPerUs, ticks: Math.round(timeUs * ticksPerUs), timeUs };
      if (hclkHz !== undefined) {
        expected.hclkHz = hclkHz;
        assert.equal(clock.hclkHz, registers.HCLK, key);
      }
      assert.deepEqual(clock, expected, key);
      assert.equal(clock.timeUs, sample.timeUs, key);
      assert.equal(clock.timeUs, sample.debug.timeUs, key);
    }
    const initial = await call('cosim_debug_inspect', q);
    verify(initial, 0);
    const step = await call('cosim_debug_step', q);
    assert.ok(step.timeUs > 0 && step.timeUs < 1, key);
    verify(step, step.timeUs);
    const after = await call('cosim_debug_inspect', q);
    assert.deepEqual(after.debug, step.debug, key);
    if (cpu.debug.coreCount > 1) verify(await call('cosim_debug_inspect', { ...q, core: 1 }), step.timeUs);
    await call('cosim_debug_advance', { sessionId, timeUs: 5 });
    verify(await call('cosim_debug_inspect', q), 5);
    await call('cosim_debug_stop', { sessionId });
  }
});

// Use the same guest divider probes as the independent upstream comparison.
// Stage a complete resource directory for each MCP child, leaving the kit intact.
for (const [key, hz, first, restored] of [
  ['soc-f103c8', 8_000_000, 875, 13875], ['soc-f407', 16_000_000, 438, 6937],
]) {
  test(key + ' · 运行时 HCLK 分频与恢复期间保持同一调度时基', async t => {
    const dir = temporary(t);
    const { circuit, assets } = fixture(key);
    const [firmware] = assets.firmware;
    const chip = firmware.target.split('.')[0];
    for (const resource of assets.resources) {
      const binary = resource.id === firmware.asset;
      const path = binary ? 'upstream/alternate/clock-' + chip + '.bin' : 'debug-engines/' + resource.id;
      const bytes = readFileSync(join(root, 'lab', path));
      if (binary) resource.sha256 = createHash('sha256').update(bytes).digest('hex');
      writeFileSync(join(dir, resource.id), bytes);
    }
    const { call } = await connect(t, dir);
    const { sessionId } = await call('cosim_debug_start', { circuit, assets });
    const q = { sessionId, uid: firmware.uid };
    const changes = [];
    let ticks = -1;
    for (let i = 0; i < 128 && changes.length < 3; i++) {
      const { debug, timeUs } = await call('cosim_debug_inspect', q);
      const clock = debug.clock;
      assert.equal(clock.hclkHz, debug.registers.HCLK);
      assert.equal(clock.ticksPerUs, 1000);
      assert.equal(clock.timeUs, timeUs);
      assert.equal(clock.timeUs, clock.ticks / 1000);
      assert.ok(clock.ticks > ticks);
      ticks = clock.ticks;
      if (changes.at(-1)?.[1] !== clock.hclkHz) changes.push([ticks, clock.hclkHz]);
      if (changes.length < 3) await call('cosim_debug_step', q);
    }
    assert.deepEqual(changes, [[0, hz], [first, hz / 2], [restored, hz]]);
    t.diagnostic('HCLK [ns, Hz] ' + JSON.stringify(changes));
    await call('cosim_debug_stop', { sessionId });
  });
}
