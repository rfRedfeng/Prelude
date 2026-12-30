// Reference runs of the CubeMX fixtures on the pinned, *unmodified* upstream.
// No Prelude source, rebuilt Wasm, adapter or host register writes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { stock, bindings } from './upstream.mjs';

const read = path => readFileSync(new URL(path, import.meta.url));
const images = JSON.parse(read('../cube/images.json'));
const fixture = name => read('../../../lab/upstream/cube/' + name);
async function reference(t, name) {
  const {chip, sha256} = images[name];
  const firmware = fixture(name + '.bin');
  assert.equal(createHash('sha256').update(firmware).digest('hex'), sha256);
  const mcu = await stock(chip, firmware);
  t.after(() => mcu.close());
  assert.equal(mcu.getPc() & ~1, firmware.readUInt32LE(4) & ~1);
  assert.equal(mcu.getSp(), firmware.readUInt32LE(0));
  return {
    drive: high => bindings.gpio_set_input(0, 0, high),
    word: address => mcu.read32(address) >>> 0,
    pc: () => mcu.getPc() & ~1,
    pulse: () => mcu.timPwmPulseUs(3, 0, images[name].hz),
    advance(thousands) {
      let serial = '';
      for (let i = 0; i < thousands; i++) {
        const step = mcu._emu.step(1000);
        assert.ok(!step.stopped && !step.halted, 'halted at 0x' + step.pc.toString(16));
        const bytes = mcu._emu.drainUart();
        serial += typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString();
      }
      return serial;
    },
  };
}

test('upstream · CubeMX F103C8, PC14 and SysTick', async t => {
  const device = await reference(t, 'stock');
  device.advance(36);
  assert.equal(device.pc(), 0x08000a92);
  assert.equal(device.word(0x40011004) >>> 24 & 15, 2);
  assert.equal(device.word(0x4001100c) & 0x4000, 0);
  const ticks = device.word(0x20000028);
  device.advance(80);
  assert.equal(device.word(0x20000028) - ticks, 10);
});

test('upstream · F103 HAL PA0 → PA5', async t => {
  const device = await reference(t, 'led');
  for (const high of [false, true, false]) {
    device.drive(high);
    device.advance(60);
    assert.equal(!!(device.word(0x4001080c) & 32), high);
  }
});

test('upstream · F103 HAL USART1 transmit', async t => {
  const device = await reference(t, 'uart');
  assert.equal(device.advance(84), 'Prelude F103 UART1\r\n');
});

test('upstream · F103 HAL DMA1 four-word transfer and PC14', async t => {
  const device = await reference(t, 'dma');
  device.advance(40);
  const values = [0x12345678, 0x13579bdf, 0x2468ace0, 0xfedcba98];
  assert.equal(device.word(0x2000003c), 2);
  for (const [i, value] of values.entries()) {
    assert.equal(device.word(0x2000000c + i * 4), value, 'source');
    assert.equal(device.word(0x20000040 + i * 4), value, 'destination');
  }
  assert.ok(device.word(0x4001100c) & 0x4000);
});

test('upstream · F103 TIM3 running, CH1 model pulse width (no PA6 waveform claim)', async t => {
  const device = await reference(t, 'tim3');
  device.advance(32);
  const tim = offset => device.word(0x40000400 + offset);
  assert.equal(tim(0) & 1, 1);
  assert.equal(tim(0x28), 7);
  assert.equal(tim(0x2c), 999);
  assert.equal(tim(0x34), 250);
  assert.equal(device.pulse(), 250);
  const count = tim(0x24);
  device.advance(2);
  assert.equal((tim(0x24) - count + 1000) % 1000, 250);
});

test('upstream · CubeMX F411VE, button debounce and all PD12–PD15 patterns', async t => {
  const device = await reference(t, 'f411ve');
  const pattern = () => device.word(0x40020c14) >>> 12 & 15;
  device.drive(false);
  device.advance(72);
  assert.equal(pattern(), 1);
  const ticks = device.word(0x20000028);
  for (const value of [2, 4, 8, 5, 1]) {
    for (const high of [true, false]) {
      device.drive(high);
      device.advance(400);
      assert.equal(pattern(), value);
    }
  }
  assert.equal(device.word(0x20000028) - ticks, 250);
});
