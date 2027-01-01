import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPinModule } from '../../core/devices/pin-module.ts';
import { w25q32 } from '../../core/devices/w25q32.ts';
import { Peripherals } from '../../core/runtime/peripherals.ts';

const erased = () => Array(256).fill(255);

// Drive the actual pin channel and scheduler. The inspector must never
// finish a pending command, change WEL or count as an SPI read.
function flash() {
  const bus = new Peripherals();
  const { definition } = w25q32;
  const part = { uid: 'memory', ref: 'FL1', profile: definition.id, nets: ['', ...definition.pins.map(p => p.role)] };
  const chip = mountPinModule(bus, part, w25q32, 1, () => definition);
  const v = new Map([['3V3', 3.3], ['VDD', 3.3], ['GND', 0]]);
  const net = { v, digital: name => v.get(name) > 1.65, voltage: name => v.get(name) ?? null };
  let tick = 0;
  function pins(cs, clock, mosi) {
    v.set('CS', cs * 3.3);
    v.set('SCK', clock * 3.3);
    v.set('MOSI', mosi * 3.3);
    bus.observe(++tick, net);
  }
  function transfer(...bytes) {
    pins(1, 0, 0);
    pins(0, 0, 0);
    for (const byte of bytes) {
      for (let bit = 7; bit >= 0; bit--) {
        const data = (byte >> bit) & 1;
        pins(0, 1, data);
        pins(0, 0, data);
      }
    }
    pins(1, 0, 0);
  }
  function finish() {
    assert.ok(Number.isFinite(bus.next));
    tick = bus.next;
    bus.observe(tick, net);
    assert.equal(bus.next, Infinity);
  }
  const current = () => {
    const pads = [];
    bus.stamp(pads);
    return 3300 / pads.find(b => b.a === 'VDD' && b.b === 'GND').r;
  };
  return { chip, bus, transfer, finish, pins, current };
}

test('W25Q32JV · only aligned page starts are accepted, with detached bytes', () => {
  const chip = w25q32.create(role => role, 1, () => 0);
  for (const invalid of [-256, -1, 1, 255, 256.5, 0x3fffff, 0x400000, 2 ** 32, NaN, Infinity, '0', null, undefined])
    for (const history of [true, false]) assert.equal(chip.inspectPage(invalid, history), undefined);
  for (const start of [0, 256, 0x3fff00]) {
    assert.deepEqual(chip.inspectPage(start), { address: start, bytes: erased() });
    assert.equal(chip.inspectPage(start, true), undefined);
    chip.inspectPage(start).bytes[0] = 0;
    assert.equal(chip.inspectPage(start).bytes[0], 255);
  }
  assert.equal(chip.next, Infinity);
  assert.equal(chip.reads, 0);
});

test('W25Q32JV · expose only completed writes, including page wrap and NOR programming', () => {
  const { chip, bus, transfer, finish } = flash();
  transfer(0x02, 0x3f, 0xff, 0xff, 0); // WEL clear
  assert.equal(chip.inspectPage(0, true), undefined);
  transfer(0x06);
  transfer(0x02, 0x3f, 0xff, 0xff, 0xa5, 0xf0);
  const before = chip.snapshot(), due = bus.next;
  assert.equal(before.busy, true);
  assert.deepEqual(chip.inspectPage(0x3fff00).bytes, erased());
  assert.equal(chip.inspectPage(0, true), undefined);
  assert.deepEqual(chip.snapshot(), before);
  assert.equal(bus.next, due);
  finish();
  const bytes = erased();
  bytes[255] = 0xa5;
  bytes[0] = 0xf0;
  const expected = { address: 0x3fff00, bytes, lastProgramAddress: 0x3fff00 };
  assert.deepEqual(chip.inspectPage(0, true), expected);
  assert.deepEqual(chip.inspectPage(0x3fff00), expected);
  assert.deepEqual(chip.inspectPage(0).bytes, erased());
  chip.inspectPage(0, true).bytes[255] = 0;
  transfer(0x06);
  transfer(0x02, 0x3f, 0xff, 0, 0x3c);
  assert.deepEqual(chip.inspectPage(0, true), expected);
  finish();
  bytes[0] = 0x30;
  assert.deepEqual(chip.inspectPage(0, true), expected);
  assert.deepEqual(chip.snapshot(), {
    reads: 0, inputs: {}, capacity: 4194304, programs: 2, erases: 0, busy: false, writeEnabled: false,
  });
});

test('W25Q32JV · preserve the last programmed page across erases and isolate fresh instances', () => {
  const { chip, transfer, finish } = flash();
  const second = flash().chip;
  transfer(0x06);
  transfer(0x02, 0x01, 0x23, 0x45, 0x12, 0x34);
  finish();
  transfer(0x06);
  transfer(0x20, 0x01, 0x2f, 0xff);
  assert.equal(chip.inspectPage(0).lastEraseAddress, undefined);
  assert.equal(chip.inspectPage(0x12300).bytes[0x45], 0x12);
  finish();
  const meta = { lastProgramAddress: 0x12300, lastEraseAddress: 0x12000 };
  assert.deepEqual(chip.inspectPage(0x12300), { address: 0x12300, bytes: erased(), ...meta });
  const bytes = erased();
  bytes.splice(0x45, 2, 0x12, 0x34);
  assert.deepEqual(chip.inspectPage(0, true), { address: 0x12300, bytes, ...meta });
  chip.inspectPage(0, true).bytes[0x45] = 0;
  for (const sector of [0x20, 0x40]) {
    transfer(0x06);
    transfer(0x20, 1, sector, 0);
    finish();
    assert.deepEqual(chip.inspectPage(0, true).bytes, bytes);
    assert.equal(chip.inspectPage(0).lastEraseAddress, 0x10000 + (sector << 8));
  }
  transfer(0x06);
  transfer(0x02, 0, 0, 0, 0x77);
  assert.deepEqual(chip.inspectPage(0, true).bytes, bytes);
  finish();
  const latest = chip.inspectPage(0x12300, true);
  assert.equal(latest.address, 0);
  assert.equal(latest.lastProgramAddress, 0);
  assert.equal(latest.lastEraseAddress, 0x14000);
  assert.equal(latest.bytes[0], 0x77);
  for (const other of [second, flash().chip]) {
    assert.equal(other.inspectPage(0, true), undefined);
    assert.deepEqual(other.inspectPage(0), { address: 0, bytes: erased() });
  }
});

test('W25Q32JV · 片选、编程、擦除及返回待机的负载随调度切换', () => {
  const { transfer, pins, finish, current } = flash();
  assert.equal(current(), 0.01);
  pins(1, 0, 0);
  pins(0, 0, 0);
  assert.equal(current(), 4);
  pins(1, 0, 0);
  transfer(6);
  transfer(2, 0, 0, 0, 0x55);
  assert.equal(current(), 15);
  finish();
  assert.equal(current(), 0.01);
  transfer(6);
  transfer(0x20, 0, 0, 0);
  assert.equal(current(), 25);
  finish();
  assert.equal(current(), 0.01);
});
