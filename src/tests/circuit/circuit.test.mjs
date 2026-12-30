import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assembleCircuit, CircuitError, modelTerminals, resolveTopology, validateCircuit } from '../../core/circuit/index.ts';
import { createEnvironment, installPassives } from '../../core/registry/index.ts';
import { installF103 } from '../../kernel/stm32f1/hal/index.ts';
import sensor from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };

const models = createEnvironment();
installPassives(models);
installF103(models);
models.registerDevice({ ...sensor, category: 'sensor' });

function circuit(name = 'button') {
  return JSON.parse(readFileSync(new URL(`../../core/circuit/examples/${name}.json`, import.meta.url)));
}

const byUid = (c, uid) => c.parts.find(p => p.uid === uid);

test('电路装配 · 无图元、无固件，端子、端口和支路独立', () => {
  const raw = circuit();
  const { board, circuit: saved, electrical } = assembleCircuit(raw, models);
  assert.deepEqual(saved, raw);
  assert.equal(board.mcu, byUid(board, 'U1'));
  assert.equal(board.controllers[0].part, board.mcu);
  assert.deepEqual(board.gpio, new Map([[0, 'KEY'], [5, 'LIGHT']]));
  assert.equal(board.mcu.nets.length, 49);
  assert.equal(new Set(board.mcu.nets.filter(n => n.startsWith('\0'))).size, 35);
  assert.deepEqual(board.leds[0].nets, ['', 'GND', 'ANODE']);
  assert.deepEqual(board.switches[0].nets, ['', '3V3', '\0SW1.2', 'KEY', '\0SW1.4']);
  assert.equal(electrical.vdd, 3.3);
  raw.parts[0].terminals.A = 'CHANGED';
  electrical.resistance.set('R1', 150);
  assert.equal(saved.parts[0].terminals.A, '3V3');
  assert.equal(assembleCircuit(saved, models).electrical.resistance.size, 0);
});

test('重复角色使用带编号的键，重复编号拒绝装配', () => {
  const model = { id: 'example', pins: [{ number: '2', role: 'VDD' }, { number: '1', role: 'VDD' }] };
  assert.deepEqual(modelTerminals(model).map(p => p.key), ['VDD#2', 'VDD#1']);
  model.pins[0].number = '1';
  assert.throws(() => modelTerminals(model), { code: 'model_terminal' });
});

test('独立供电名映射，避免将旧名意外短接到电源', () => {
  const raw = circuit();
  raw.supply = { power: 'VIN', ground: 'VSS', volts: 3.2 };
  assert.throws(() => assembleCircuit(raw, models), { code: 'reserved_net' });
  for (const part of raw.parts) {
    for (const [key, net] of Object.entries(part.terminals)) {
      if (net === '3V3') part.terminals[key] = 'VIN';
      if (net === 'GND') part.terminals[key] = 'VSS';
    }
  }
  const { board, electrical } = assembleCircuit(raw, models);
  assert.equal(electrical.vdd, 3.2);
  assert.equal(board.mcu.nets[1], '3V3');
  assert.equal(board.mcu.nets[8], 'GND');
  byUid(raw, 'SW1').terminals.A = '+3V3';
  assert.throws(() => validateCircuit(raw, models), { code: 'reserved_net' });
});

test('线网校验保留 0 Ω 跳线和开关两侧，开关断开时不合并', () => {
  const { board } = assembleCircuit(circuit('thermal-switch'), models);
  const part = byUid(board, 'R4');
  assert.equal(part.ohms, 0);
  const off = resolveTopology(board, new Set(), models.targets);
  const on = resolveTopology(board, new Set(['SW2']), models.targets);
  assert.equal(off.root('SDA'), off.root('JUMPER'));
  assert.notEqual(off.root('JUMPER'), off.root('REMOTE'));
  assert.equal(on.root('SDA'), on.root('REMOTE'));
  assert.deepEqual(part.nets, ['', 'SDA', 'JUMPER']);
  assert.equal(board.sensors[0].nets[1], 'REMOTE');
});

test('未建模项单列，只有 UID 决定身份', () => {
  const raw = circuit();
  raw.omitted.push({ uid: 'open1', ref: 'R1' });
  const { board } = assembleCircuit(raw, models);
  assert.deepEqual(board.omitted, raw.omitted);
  assert.equal(board.parts.length, raw.parts.length);
  assert.match(board.warnings[0], /open1.*开路/);
  assert.equal(byUid(board, 'open1'), undefined);
});

for (const [name, change, code, path] of [
  ['版本不符', c => c.version++, 'version', 'version'],
  ['重复实例', c => c.parts[1].uid = 'SW1', 'duplicate_uid', 'parts[1].uid'],
  ['重复未建模实例', c => c.omitted.push(c.parts.map(({ uid, ref }) => ({ uid, ref }))[0]), 'duplicate_uid', 'omitted[0].uid'],
  ['缺少供电声明', c => delete c.supply, 'object', 'supply'],
  ['供电超限', c => c.supply.volts = 5, 'supply_range', 'supply.volts'],
  ['主控少一只 VDD', c => byUid(c, 'U1').terminals.VDD2 = null, 'supply_pin', 'U1.nets[36]'],
  ['0 Ω 短路', c => { const r = byUid(c, 'R2'); r.ohms = 0; r.terminals.P = '3V3'; }, 'supply_short', 'R2'],
  ['混用 GPIO 号', c => byUid(c, 'U1').terminals[5] = 'LIGHT', 'terminal', 'parts[2].terminals.5'],
  ['丢失端子', c => delete byUid(c, 'D1').terminals.A, 'terminal', 'parts[4].terminals.A'],
  ['空名冒充悬空', c => c.parts[0].terminals.A2 = '', 'name', 'parts[0].terminals.A2'],
  ['冒充内部悬空名', c => c.parts[0].terminals.B = '\0SW1.2', 'name', 'parts[0].terminals.B'],
  ['未知模型', c => c.parts[0].profile = 'unknown', 'missing_model', 'parts[0].profile'],
  ['错误模型版本', c => c.parts[0].version++, 'model_version', 'parts[0].version'],
  ['数值带未解析后缀', c => c.parts[1].ohms = '10k', 'parameter', 'parts[1].ohms'],
  ['错误单位', c => c.parts[1].farads = 1e-6, 'parameter', 'parts[1].farads'],
  ['图纸属性进入电路', c => c.parts[0].x = 100, 'field', 'parts[0].x'],
  ['夹带执行参数', c => c.parts[0].script = 'example', 'field', 'parts[0].script'],
]) {
  test('输入诊断 · ' + name, () => {
    const raw = circuit();
    change(raw);
    assert.throws(() => validateCircuit(raw, models), error =>
      error instanceof CircuitError && error.code === code && error.path === path);
  });
}
