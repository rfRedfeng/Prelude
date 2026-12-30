import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, json, root } from '../parity/client.mjs';

const path = 'lab/debug-engines/';
const resources = join(root, path);
const catalog = json(path + 'machines.json');
const probes = Object.keys(catalog).filter(key => key.startsWith('soc-'));
assert.equal(probes.length, 54);
assert.equal(new Set(probes.map(key => catalog[key].target)).size, probes.length);

function near(value, expected, label) {
  assert.ok(Number.isFinite(value) && Math.abs(value - expected) < 0.001,
    label + ' · expected ' + expected + ', got ' + value);
}

// The 30 Ω driver sources or sinks current into R1 (330 Ω) and D1
// (2 V knee, 10 Ω slope). The optional 10 kΩ pull-up also feeds this node.
function checkLoad(sample, pin, high, label, pullUp = false) {
  const pad = sample.ports[pin];
  assert.equal(pad.quality, 'valid', label);
  assert.equal(pad.configuration.type, 'push-pull', label);
  assert.equal(pad.configuration.mode, pin === 6 ? 'alternate' : 'output', label);
  assert.equal(pad.drive, high ? 3.3 : 0, label);
  assert.equal(pad.level, high, label);
  near(pad.volts, high ? 3.195 : pullUp ? 0.010 : 0, label + ' V');
  near(pad.ma, (pad.drive - pad.volts) * 1000 / 30, label + ' GPIO mA');
  const pullMA = pullUp ? (3.3 - pad.volts) / 10 : 0;
  near(sample.currentsMA.D1, high ? 3.514 : 0, label + ' D1 mA');
  near(sample.currentsMA.D1, Math.max(0, pad.volts - 2) * 1000 / 340, label + ' R1 mA');
  near(sample.currentsMA.D1, pad.ma + pullMA, label + ' KCL');
}

async function run(call, key, body, adjust) {
  const circuit = json(path + key + '.json');
  const assets = json(path + key + '.assets.json');
  const model = catalog[key];
  const parts = Object.fromEntries(circuit.parts.map(part => [part.uid, part]));
  assert.equal(parts.U1.terminals.PA0, 'KEY', key);
  assert.equal(parts.U1.terminals[model.output], 'LIGHT', key);
  assert.equal(parts.R1.ohms, 330, key);
  adjust?.(circuit, parts);
  const { sessionId, controllers } = await call('cosim_debug_start', { circuit, assets });
  try {
    assert.equal(controllers.length, 1, key);
    const [mcu] = controllers;
    assert.equal(mcu.target, model.target, key);
    assert.equal(mcu.architecture, model.architecture, key);
    const query = { sessionId, uid: 'U1' };
    const vector = readFileSync(join(resources, key + '.bin'));
    const initial = await call('cosim_debug_inspect', query);
    assert.equal(initial.debug.registers.SP, vector.readUInt32LE(0), key);
    assert.equal(initial.debug.pc, vector.readUInt32LE(4) & ~1, key);
    assert.equal((await call('cosim_debug_step', query)).progress.executed, 1, key);
    let retired = 1;
    await body(async (timeUs, closed) => {
      if (closed !== undefined) {
        const input = {uid: 'SW1', name: 'closed', value: closed};
        assert.ok((await call('cosim_debug_input', { sessionId, input })).applied, key);
      }
      await call('cosim_debug_advance', {sessionId, timeUs});
      const sample = await call('cosim_debug_inspect', {
        ...query, address: mcu.debug.ram.start, length: 12,
      });
      assert.equal(sample.timeUs, timeUs, key);
      assert.ok(sample.debug.registers.HCLK > 0 && sample.debug.retired > retired, key);
      retired = sample.debug.retired;
      return sample;
    });
  } finally {
    assert.ok((await call('cosim_debug_stop', {sessionId})).stopped, key);
  }
}

// Each real stdio MCP server has a 25 s lifetime. Keep the large SVDs in
// small batches so slow machines also get a fresh server per group.
for (let start = 0; start < probes.length; start += 9) {
  const batch = probes.slice(start, start + 9);
  test('MCP · STM32 ' + (start + 1) + '–' + (start + batch.length) + ' · SW1 → PA0 → PA5 → D1', async t => {
    const {call} = await connect(t, resources);
    for (const key of batch) await run(call, key, async sample => {
      assert.equal(catalog[key].output, 'PA5', key);
      for (const [i, high] of [false, true, false].entries()) {
        const reading = await sample((i + 1) * 64, high);
        const ram = Buffer.from(reading.debug.memory.bytes);
        assert.equal(ram.readUInt32LE(0), catalog[key].tag, key);
        assert.equal(ram.readUInt32LE(8), Number(high), key);
        if (i === 2) assert.ok(ram.readUInt32LE(4) > 0, key + ' SysTick');
        assert.equal(reading.ports[0].level, high, key);
        near(reading.ports[0].volts, high ? 3.3 : 0, key + ' PA0 V');
        checkLoad(reading, 5, high, key);
      }
    });
  });
}

test('MCP · CubeMX F103 HAL · PA0 外部 10 kΩ 上拉与内部下拉，PA5 驱动 D1', async t => {
  const {call} = await connect(t, resources);
  await run(call, 'cube-led', async sample => {
    for (const [i, closed] of [false, true, false].entries()) {
      const reading = await sample((i + 1) * 3500, closed);
      const input = reading.ports[0];
      assert.equal(input.level, !closed);
      // Internal 45 kΩ pull-down divides 3.3 V to 2.7 V with SW1 open.
      near(input.volts, closed ? 0 : 2.7, 'PA0 V');
      near(input.ma, closed ? 0 : -0.06, 'PA0 mA');
      checkLoad(reading, 5, !closed, 'cube-led');
    }
  }, (_, {SW1, R2}) => {
    assert.equal(R2.ohms, 10000);
    R2.terminals.N = '3V3';
    SW1.terminals.A = 'GND';
  });
});

test('MCP · CubeMX TIM3 CH1 · PA6 上拉和 LED 负载下的 1 kHz / 25% PWM', async t => {
  const {call} = await connect(t, resources);
  await run(call, 'cube-tim3', async sample => {
    const levels = [];
    for (let us = 5000; us < 7000; us += 50) {
      const reading = await sample(us);
      const high = reading.ports[6].level;
      checkLoad(reading, 6, high, 'cube-tim3 ' + us + ' µs', true);
      levels.push(high);
    }
    const first = levels.slice(0, 20);
    assert.deepEqual(levels.slice(20), first);
    assert.equal(first.filter(Boolean).length, 5);
    assert.equal(first.filter((high, i) => high !== first[(i + 1) % first.length]).length, 2);
  }, circuit => {
    circuit.parts.push({uid: 'R3', ref: 'R3', profile: 'generic.resistor', version: 1,
      terminals: {P: '3V3', N: 'LIGHT'}, ohms: 10000});
  });
});
