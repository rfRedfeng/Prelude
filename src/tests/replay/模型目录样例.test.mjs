// 调研用合成数据，只验证两个样例的选型和直接接线。无 EDA 调用，不启动固件。
import {candidate} from './网表选型样例.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalog = JSON.parse(readFileSync(new URL('./模型目录样例.json', import.meta.url)));
const { profiles, models } = catalog;
const [mcu, sensor] = profiles;
const model = models.find(m => m.id === sensor.modelRef);
assert.equal(catalog.status, 'research-only');
assert.equal(model.abi, 1);
assert.deepEqual(Object.keys(sensor.portToPin).sort(), [...model.requiredPorts].sort());
for (const [port, number] of Object.entries(sensor.portToPin)) assert.equal(sensor.symbolPins[number], port);
for (const [number, gpio] of Object.entries(mcu.supportedGpioByPin)) assert.equal(mcu.symbolPins[number], 'IO' + gpio);
for (const [p, count] of [[mcu, 27], [sensor, 9]]) {
  const pads = Object.keys(p.symbolPins).reduce((n, key) => n + (p.padMultiplicityOverrides[key] ?? 1), 0);
  assert.equal(pads, count);
}

const base = { supplier: 'LCSC', supplierPart: 'C80862', manufacturer: 'Sensirion(瑞士盛思锐)',
  mpn: 'SHT31-DIS-B2.5kS', footprintName: 'DFN-8_L2.5-W2.5-P0.50-BL-EP', symbolPins: sensor.symbolPins };
assert.equal(candidate(base), sensor.profileId);
assert.equal(candidate({ ...base, supplierPart: null }), sensor.profileId);
assert.equal(candidate({ ...base, mpn: 'SHT31' }), 'review');
assert.equal(candidate({ ...base, supplier: 'other' }), 'review');
assert.equal(candidate({ ...base, supplierPart: 'C2934560' }), 'review');
assert.equal(candidate({ ...base, footprintName: 'DFN-8' }), 'review');
assert.equal(candidate({ ...base, symbolPins: { ...sensor.symbolPins, 1: 'SCL' } }), 'review');
assert.equal(candidate({ ...base, dnp: true }), 'excluded');
assert.equal(candidate({ ...base, supplierPart: null, mpn: 'SHT31' }), 'unknown');
assert.equal(candidate(base, [...profiles, sensor]), 'review');

// 输入为两个已选器件按物理脚号索引的非空网络 ID，限当前样例的引脚子集。
function direct(u1, u2) {
  const a = sensor.address;
  const low = u2[a.lowReference], high = u2[a.highReference];
  if (!low || !high || low === high) return 'rails';
  const addr = u2[a.pin] === low ? a.low : u2[a.pin] === high ? a.high : null;
  if (addr === null) return 'address-unknown';
  if (!model.allowedAddressesForPilot.includes(addr)) return 'unsupported-address';
  const pins = {};
  for (const port of model.requiredPorts) {
    const net = u2[sensor.portToPin[port]];
    if (!net || [low, high].includes(net)) return 'invalid-net';
    const ends = Object.keys(u1).filter(k => u1[k] === net);
    if (ends.length !== 1 || !Object.hasOwn(mcu.supportedGpioByPin, ends[0])) return 'unresolved';
    pins[port] = mcu.supportedGpioByPin[ends[0]];
  }
  return pins.SDA === pins.SCL ? 'short' : { pins, addr };
}
const u1 = { 4: 'N1', 5: 'N2', 6: 'N3' };
const u2 = { 1: 'N1', 4: 'N2', 2: 'L', 8: 'L', 5: 'H' };
assert.deepEqual(direct(u1, u2), { pins: { SDA: 5, SCL: 6 }, addr: 68 });
assert.deepEqual(direct(u1, { ...u2, 1: 'N3' }), { pins: { SDA: 7, SCL: 6 }, addr: 68 });
assert.equal(direct(u1, { ...u2, 1: '' }), 'invalid-net');
assert.equal(direct(u1, { ...u2, 1: 'N2' }), 'short');
assert.equal(direct({ ...u1, 6: 'N1' }, u2), 'unresolved');
assert.equal(direct(u1, { ...u2, 2: 'H' }), 'unsupported-address');
assert.equal(direct(u1, { ...u2, 2: '' }), 'address-unknown');
assert.equal(direct(u1, { ...u2, 5: 'L' }), 'rails');
console.log('目录引用、脚号、焊盘计数、10 组选型和 8 组直连断言通过');
