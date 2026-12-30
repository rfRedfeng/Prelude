import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { symbols } from '../../extension/build/tests/fixture.mjs';
import { bindingState, compileBindings } from '../../extension/src/bindings.ts';
import { originalParts } from '../../extension/src/board.ts';
import { solve } from '../../extension/src/circuit.ts';
import { coordinate } from '../../extension/src/coordinator.ts';
import { plan } from '../../extension/src/devices.ts';
import { definition } from '../../extension/src/registry.ts';

function load(name, key) {
  const input = new URL(`../../examples/baseline/plugin/${name}.json`, import.meta.url);
  const page = JSON.parse(readFileSync(input))[key];
  const raw = {
    symbols: symbols(page),
    components: page.components,
    wires: page.wires.map(([line, net]) => ({ line, net })),
  };
  const board = compileBindings(raw);
  assert.deepEqual(board.warnings, []);
  for (const part of originalParts(board)) {
    // A virtual target cannot supply the original part's catalogue number.
    const { match } = definition(part.profile);
    assert.equal(part.props['Supplier Part'], match.lcsc);
    assert.equal(part.props.FootprintName, match.footprint);
    assert.ok(part.props.Device && part.props.Symbol);
  }
  return { raw, page, board };
}

// Observe the original symbols and the simulated bodies at their actual
// anchors. coordinate() checks geometry independently of source net names.
function rebuild(page, board, disconnect) {
  const { devices, wires } = plan(board);
  const observed = originalParts(board).map(({ uid, ref, props }) => ({
    uid, ref, id: uid, model: 'PRV', device: props.Device, symbol: props.Symbol,
    pins: page.parts.find(p => p.uid === uid).pos[3],
  }));
  const models = { LED: 'Led', SW: 'Switch', R: 'Resistor', V: 'Rail', G: 'Ground' };
  for (const d of devices) {
    observed.push({
      uid: d.uid, ref: d.ref, id: d.uid, model: models[d.model], value: d.value, voltage: d.value,
      pins: d.anchors.map(([x, y], i) => [String(i + 1), '', x, y]),
    });
  }
  if (disconnect) wires.find(w => w.net === disconnect).line[0] += 5;
  return coordinate(board, devices, observed, wires);
}

test('合成灯控页 · 三个触点、四路灯及 R1 探头方向', () => {
  const { page, board } = load('lamps', 'value');
  const target = rebuild(page, board);
  assert.deepEqual(target.switches.map(p => p.ref), ['SW1', 'SW2', 'SW3']);
  assert.deepEqual(target.leds.map(p => p.ref), ['LED1', 'LED2', 'LED3', 'LED4']);
  const inputs = (...closed) => {
    const { levels } = solve(target, new Set(closed), 0, 0);
    return [0, 1, 3].map(io => levels.get(io));
  };
  assert.deepEqual(inputs(), [false, true, false]);
  assert.deepEqual(inputs(target.switches[0].uid), [true, true, false]);
  assert.deepEqual(inputs(target.switches[1].uid), [false, false, false]);
  assert.deepEqual(inputs(target.switches[2].uid), [false, true, true]);
  const r1 = target.resistors.find(p => p.ref === 'R1');
  assert.equal(r1.nets[1], target.leds[0].nets[2]);
  assert.equal(r1.nets[2], target.gpio.get(4));
  for (const [index, led] of target.leds.entries()) {
    const bit = 1 << (4 + index);
    const { currents } = solve(target, new Set(), bit, bit);
    assert.ok(Math.abs(currents.get(led.uid) - 3.514) < 0.001);
    assert.deepEqual([...currents].filter(([, ma]) => ma > 0).map(([id]) => id), [led.uid]);
  }
});

test('合成温控页 · 按实际导线回读、断 SDA、换绑 S3 后保留原料号', () => {
  const { raw, page, board } = load('thermal', 'data');
  const target = rebuild(page, board);
  assert.deepEqual(solve(target, new Set(), 0, 0).wiring, { pins: { SDA: 5, SCL: 6 }, addr: 0x44 });
  const r3 = target.resistors.find(p => p.ref === 'R3');
  assert.equal(r3.ohms, 330);
  assert.equal(r3.nets[1], target.gpio.get(7));
  assert.equal(r3.nets[2], target.leds[0].nets[2]);
  assert.throws(() => rebuild(page, board, 'SDA'), /仿真链路与源图不一致/);

  const { models, rows } = bindingState(raw);
  const chip = models.find(m => m.target === 'esp32s3' && m.virtual);
  const pads = rows.find(row => row.uid === board.mcu.uid).pins;
  const roles = { VDD: '3V3', EN: 'EN', GND: 'GND', EP: 'EP', IO8: 'IO5', IO9: 'IO6', IO38: 'IO7' };
  const pins = Object.fromEntries(chip.pins.filter(p => roles[p.role]).map(p =>
    [p.number, pads.find(pad => pad.name === roles[p.role]).number]));
  const switched = compileBindings(raw, { [board.mcu.uid]: { profile: chip.id, pins } });
  assert.equal(switched.mcu.props['Supplier Part'], 'C2934560');
  assert.deepEqual(switched.gpio, new Map([[8, 'SDA'], [9, 'SCL'], [38, 'OUT']]));
  const restored = compileBindings(raw);
  assert.deepEqual(restored.gpio, new Map([[5, 'SDA'], [6, 'SCL'], [7, 'OUT']]));
});
