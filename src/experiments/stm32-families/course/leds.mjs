// Replay two stable GPIO writes. No cycle timing and no board-specific DS aliases.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNodalSolver, PinChannel } from '../../../core/solver/index.ts';

const ids = [0, 1];
function solve({ mode, odr }, open) {
  const pads = { uid: 'pins', nets: ['', 'PB0', 'PB1'] };
  const resistors = ids.map(i => ({ uid: 'R' + i, nets: ['', '3V3', 'A' + i], ohms: 510 }));
  const leds = ids.map(i => ({ uid: 'L' + i, nets: ['', open && i ? 'NC' : 'PB' + i, 'A' + i] }));
  const net = createNodalSolver({
    parts: [pads, ...resistors, ...leds], switches: [], sensors: [], resistors, leds,
  }, { vdd: 3.3, resistance: new Map() }, 1);
  const pins = new PinChannel(new Map([[0, 'PB0'], [1, 'PB1']]), {
    pad(i) {
      if (((mode >> (2 * i)) & 3) !== 1) return { high: false, low: false };
      const high = Boolean(odr & (1 << i));
      return { high, low: !high };
    },
    receive() {},
  });
  const drivers = [];
  pins.stamp(drivers);
  net.drive(drivers, new Set(), 0);
  pins.sample(net);
  pins.measure(net);
  return ids.map(i => ({ ...pins.ports.get(i), ledMA: net.currents().get('L' + i) }));
}

const rows = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.deepEqual(rows.normal, rows.corrupt);
const baseline = new Map();
for (const [variant, open] of [['normal', false], ['one-output', false], ['normal', true],
  ['one-output', true], ['normal', false]]) {
  for (const state of rows[variant]) {
    const { odr } = state;
    const readings = solve(state, open);
    if (!baseline.has(odr)) baseline.set(odr, readings);
    assert.deepEqual(readings[0], baseline.get(odr)[0]);
    if (variant === 'normal' && !open) assert.deepEqual(readings, baseline.get(odr));
    for (const i of ids) {
      const z = i === 1 && variant === 'one-output';
      const on = !(odr & (1 << i)) && !z && !(i && open);
      // 3.3 V rail, 2 V LED knee, 510 Ω series + 10 Ω LED slope + 30 Ω driver.
      const expected = on ? 1300 / 550 : 0;
      const pin = readings[i];
      assert.ok(Math.abs(pin.ledMA - expected) < 1e-5 && Math.abs(pin.ma + expected) < 1e-5);
      assert.equal(pin.quality, z ? (open ? 'floating' : 'transition') : 'valid');
      assert.equal(pin.drive, z ? null : (odr & (1 << i) ? 3.3 : 0));
      if (!z) assert.ok(Math.abs(pin.volts - (pin.drive || expected * 0.03)) < 1e-5);
    }
    console.log(variant, open ? 'PB1 branch open' : 'connected', 'ODR=' + odr,
      readings.map(r => r.ledMA.toFixed(3) + ' mA / ' + r.quality).join(', '));
  }
}
