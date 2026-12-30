import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, json, root } from '../../parity/client.mjs';
import { espModels } from '../../../kernel/families/esp.ts';
import { familyPackages } from '../../../kernel/families/index.ts';
import { espPackage } from '../../../kernel/esp/package.ts';
import { event } from '../../../kernel/port.ts';

// The kit shares verified Wasm and ROM with the regular debugger examples.
// Rebuilding a single local project must not hide the remaining kit examples.
function fixture(key) {
  const local = 'lab/upstream/esp/fixtures/';
  const generated = existsSync(join(root, local, key + '.assets.json'));
  const directory = generated ? local : 'lab/debug-engines/';
  const name = directory + key + (generated ? '' : '-gpio');
  return {
    directory: join(root, directory),
    spec: () => ({ circuit: json(name + '.json'), assets: json(name + '.assets.json') }),
  };
}

const targets = [espPackage('C3'), espPackage('S3'), ...familyPackages(new Set(espModels.map(m => m.id)))];

for (const { target, backend } of targets) {
  const key = backend.assets[0].split('.')[0];
  const expectedId = key === 'p4rev3' ? 'esp32p4' : target.id;
  const { directory, spec } = fixture(key);

  test(key + ' · ESP-IDF 驱动开关、LED 与定时器，MCP 单步和回读', async t => {
    const { call } = await connect(t, directory);
    const { sessionId, controllers } = await call('cosim_debug_start', spec());
    const q = { sessionId, uid: 'U1' };
    assert.equal(controllers[0].target, target.id);
    const address = controllers[0].debug.ram.start;
    const initial = await call('cosim_debug_inspect', { ...q, address, length: 4 });
    assert.equal(initial.debug.memory.bytes.length, 4);
    const step = await call('cosim_debug_step', q);
    assert.equal(step.progress.executed, 1);
    assert.notEqual(step.debug.pc, initial.debug.pc);
    const readings = [];
    for (const [closed, timeUs] of [[false, 55000], [true, 65000], [false, 75000]]) {
      await call('cosim_debug_input', { sessionId, input: { uid: 'SW1', name: 'closed', value: closed } });
      await call('cosim_debug_advance', { sessionId, timeUs });
      const sample = await call('cosim_debug_inspect', q);
      const { ports, uart, currentsMA, debug } = sample;
      assert.equal(sample.timeUs, timeUs);
      assert.equal(ports[4].level, closed);
      assert.equal(ports[4].drive, null);
      assert.equal(ports[5].drive, closed ? 3.3 : 0);
      assert.equal(ports[5].configuration?.mode, 'output');
      assert.equal(ports[2].level, false);
      if (key !== 'c3' && key !== 's3') {
        assert.equal(debug.registers['GPIO.IN'] >>> 4 & 1, +closed);
        assert.equal(debug.registers['PAD.IO5'] & 3, 2 + Number(closed));
      }
      assert.ok(Math.abs(currentsMA.D1 - (closed ? 3.514 : 0)) < 0.005);
      const reports = [...uart.matchAll(/PROBE (\S+) IO4=([01]) us=(\d+)/g)];
      assert.equal(reports.length, readings.length + 1, uart.slice(-220));
      const [, chip, value, firmwareUs] = reports.at(-1);
      assert.equal(chip, expectedId);
      assert.equal(Number(value), +closed);
      readings.push(Number(firmwareUs));
      t.diagnostic(`${timeUs} µs · IO4=${+closed} · IO5=${ports[5].drive} V · D1=${currentsMA.D1.toFixed(3)} mA · esp_timer=${firmwareUs} µs`);
    }
    // The first sample is taken at app_main, not at the 55 ms input event.
    // Compare intervals since esp_timer's epoch is chip/boot dependent.
    assert.ok(readings[1] > readings[0]);
    assert.ok(Math.abs(readings[2] - readings[1] - 10000) <= 1000, String(readings));
    assert.equal((await call('cosim_debug_stop', { sessionId })).stopped, true);
  });

  test(key + ' · IO2 连续 GPIO 写入在一次长时间推进中保留两个边沿', async t => {
    const read = id => readFileSync(join(directory, id));
    const chip = await backend.engine.boot(target.id, read(key + '-gpio.bin'), async id => read(id));
    t.after(() => chip.free());
    const levels = new Map([[2, false], [4, false], [5, false]]);
    const send = () => chip.receive(levels, new Map(), 3.3);
    const mhz = chip.cycles_per_us();
    function run(closed, timeUs) {
      levels.set(4, closed);
      send();
      const edges = [];
      const end = timeUs * mhz;
      while (chip.cycles() < end) {
        const before = chip.cycles();
        const flags = chip.run(Math.min(chip.next ?? Infinity, end));
        const now = chip.cycles();
        assert.ok(now > before && now <= end);
        assert.equal(flags & event.stopped, 0);
        const updated = chip.update?.(now, flags);
        if (!(flags & event.pads) && !updated) continue;
        const high = chip.pad(2).high;
        if (levels.get(2) !== high) edges.push({ now, high });
        levels.set(2, high);
        levels.set(5, chip.pad(5).high);
        send();
      }
      assert.equal(chip.cycles(), end);
      assert.equal(chip.pad(5).high, closed);
      return edges;
    }
    run(false, 55000);
    const edges = run(true, 65000);
    assert.deepEqual(edges.map(e => e.high), [true, false]);
    const width = edges[1].now - edges[0].now;
    assert.ok(width > 0 && width < mhz);
    t.diagnostic(`IO2 · ${width} / ${mhz} µs（功能计时）`);
  });
}

test('c6 · 交换 IO5 和 IO2 的接线后，固件仍读到闭合，LED 不再持续点亮', async t => {
  const { directory, spec } = fixture('c6');
  const { call } = await connect(t, directory);
  const { circuit, assets } = spec();
  const cpu = circuit.parts.find(p => p.uid === 'U1');
  [cpu.terminals.IO2, cpu.terminals.IO5] = [cpu.terminals.IO5, cpu.terminals.IO2];
  const { sessionId } = await call('cosim_debug_start', { circuit, assets });
  await call('cosim_debug_input', { sessionId, input: { uid: 'SW1', name: 'closed', value: true } });
  await call('cosim_debug_advance', { sessionId, timeUs: 55000 });
  const { ports, currentsMA, uart } = await call('cosim_debug_inspect', { sessionId, uid: 'U1' });
  assert.match(uart, /PROBE esp32c6 IO4=1/);
  assert.equal(ports[5].level, true);
  assert.equal(ports[2].level, false);
  assert.equal(currentsMA.D1, 0);
  await call('cosim_debug_stop', { sessionId });
});
