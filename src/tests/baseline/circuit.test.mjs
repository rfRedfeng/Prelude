import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { convert } from '../../extension/src/board.ts';
import { solve } from '../../extension/src/circuit.ts';
import { installF103 } from '../../kernel/stm32f1/hal/index.ts';

// Exercise the old reader against frozen inputs, never regenerate them from the reader.
installF103();

function read(name) {
  return JSON.parse(readFileSync(new URL(`../../examples/baseline/circuits/${name}.json`, import.meta.url)));
}

function load({ symbols, components, wires }) {
  const board = convert(symbols, components, wires);
  board.pinSimulation = true;
  return board;
}

for (const name of ['button', 'thermal', 'thermal-switch', 'wire']) {
  test(`${name} · 物理脚号、独立悬空端、外部支路和 F103 端子映射`, () => {
    const input = read(name);
    const board = load(input);
    const button = name === 'button';
    const series = name === 'thermal-switch';
    const sensor = name === 'thermal' || series;
    const ports = button ? [[0, 'KEY'], [5, 'LIGHT']] : [[5, 'LIGHT'], [22, 'SCL'], [23, 'SDA']];
    assert.equal(board.controllers.length, 1);
    assert.equal(board.mcu.uid, 'U1');
    assert.equal(board.mcu.profile, 'st.stm32f103c8t6.lqfp48.v1');
    assert.equal(board.mcu.pins.length, 48);
    assert.deepEqual(board.gpio, new Map(ports));

    // Expected nets use physical pin numbers, not processor terminal IDs.
    const nets = {
      U1: { 1: '3V3', 7: '3V3', 8: 'GND', 9: '3V3', 15: 'LIGHT', 23: 'GND', 24: '3V3',
        35: 'GND', 36: '3V3', 44: 'GND', 47: 'GND', 48: '3V3' },
      R1: { 1: 'LIGHT', 2: 'ANODE' },
      D1: { 1: 'GND', 2: 'ANODE' },
    };
    if (button) {
      nets.U1[10] = 'KEY';
      nets.SW1 = { 1: '3V3', 3: 'KEY' };
      nets.R2 = { 1: 'KEY', 2: 'GND' };
    } else {
      nets.U1[42] = 'SCL';
      nets.U1[43] = 'SDA';
      nets.R2 = { 1: 'SDA', 2: '3V3' };
      nets.R3 = { 1: 'SCL', 2: '3V3' };
    }
    if (sensor) nets.U2 = { 1: series ? 'REMOTE' : 'SDA', 2: 'GND', 4: 'SCL', 5: '3V3', 8: 'GND' };
    if (series) {
      nets.R4 = { 1: 'SDA', 2: 'JUMPER' };
      nets.SW2 = { 1: 'JUMPER', 3: 'REMOTE' };
      nets.R5 = { 1: 'REMOTE', 2: '3V3' };
    }

    assert.deepEqual(board.parts.map(p => p.uid).sort(), Object.keys(nets).sort());
    const open = new Set();
    for (const part of board.parts) {
      for (const { number } of part.pins) {
        const id = `${part.uid}.${number}`;
        const expected = nets[part.uid][number];
        const net = part.nets[number];
        assert.equal(input.components[part.uid].pinInfoMap[number].net, expected ?? '', id);
        if (expected) assert.equal(net, expected, id);
        else {
          assert.ok(net.startsWith('\0') && !open.has(net), id);
          open.add(net);
        }
      }
    }
    const ohms = { R1: 330, R2: 10000 };
    if (!button) ohms.R3 = 10000;
    if (series) Object.assign(ohms, { R4: 0, R5: 10000 });
    assert.deepEqual(Object.fromEntries(board.resistors.map(p => [p.uid, p.ohms])), ohms);
    assert.deepEqual(board.sensors.map(p => p.uid), sensor ? ['U2'] : []);
    assert.deepEqual(board.switches.map(p => p.uid), button ? ['SW1'] : series ? ['SW2'] : []);
    const { wirings, issues } = solve(board, new Set(), 0, 0);
    assert.deepEqual(issues, []);
    if (sensor) assert.deepEqual(wirings.get('U2'), { pins: { SDA: 23, SCL: 22 }, addr: 0x44 });
    else assert.equal(wirings.size, 0);
  });
}

test('SW1 开合改变 PA0 电平，SW2 开合决定 PB7 能否拉低远端 SDA', () => {
  const button = load(read('button'));
  assert.equal(solve(button, new Set(), 0, 0).levels.get(0), false);
  assert.equal(solve(button, new Set(['SW1']), 0, 0).levels.get(0), true);

  // The diagnostic path through SW2 is a candidate even when the contacts are open.
  const series = load(read('thermal-switch'));
  function remoteCurrent(closed) {
    const state = solve(series, new Set(closed), 0, 1 << 23);
    return state.loads.find(p => p.uid === 'R5').ma;
  }
  assert.ok(Math.abs(remoteCurrent([])) < 1e-6);
  // R2 and R5 in parallel feed the 30 Ω output. R5.1 → R5.2 is negative.
  assert.ok(Math.abs(remoteCurrent(['SW2']) + 3300 / (10000 + 2 * 30)) < 1e-6);
});

test('D1 极性 · PA5 静态驱动时只有正向接线导通，脚名冲突时拒绝绑定', () => {
  const input = read('button');
  const pins = input.components.D1.pinInfoMap;
  const current = () => solve(load(input), new Set(), 1 << 5, 1 << 5).currents.get('D1');
  assert.ok(Math.abs(current() - 1300 / 370) < 1e-6);
  [pins[1].net, pins[2].net] = [pins[2].net, pins[1].net];
  assert.equal(current(), 0);
  pins[1].name = 'A';
  assert.throws(() => load(input), /D1.*极性/);
});

test('静态校验 · 主控断供与非法阻值不得进入正常运行', () => {
  const supply = read('thermal');
  supply.components.U1.pinInfoMap[24].net = '';
  assert.throws(() => solve(load(supply), new Set(), 0, 0), /U1.*3V3/);
  const invalid = read('button');
  invalid.components.R1.props.Value = '330uF';
  assert.throws(() => load(invalid), /R1.*阻值/);
});
