import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { bootMachine } from '../../../kernel/stm32/machine/st.ts';
import { event } from '../../../kernel/port.ts';

const root = new URL('../../../lab/', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const manifest = JSON.parse(readFileSync(new URL('images.json', import.meta.url)));
const assets = async name => read('debug-engines/' + name);
const stamp = v => '0x' + (v >>> 0).toString(16).padStart(8, '0');
const pinC14 = 2 * 16 + 14;
const leds = [12, 13, 14, 15].map(bit => 3 * 16 + bit);

// Use real firmware only. Expected values come from the linked images, source
// and the nominal input clock, never host edits to MCU RAM, registers or time.
async function start(t, name) {
  const { chip, sha256, hz } = manifest[name];
  const image = process.env.COSIM_CUBE_DIR
    ? readFileSync(resolve(process.env.COSIM_CUBE_DIR, name + '.bin')) : read('upstream/cube/' + name + '.bin');
  assert.equal(createHash('sha256').update(image).digest('hex'), sha256, name + '.bin changed');
  const cpu = await bootMachine(chip, image, assets);
  t.after(() => cpu.free());
  assert.equal(cpu.cycles(), 0);
  assert.equal(cpu.cycles_per_us(), 1000);
  assert.ok(cpu.debug);
  const registers = cpu.debug.registers();
  assert.equal(registers.SP, image.readUInt32LE(0));
  assert.equal(registers.PC & ~1, image.readUInt32LE(4) & ~1);
  assert.equal(registers.HCLK, hz);
  return cpu;
}

function pc(cpu) {
  return cpu.debug.registers().PC & ~1;
}

function to(cpu, us, sample) {
  const deadline = us * cpu.cycles_per_us();
  let stagnant = 0;
  while (cpu.cycles() < deadline) {
    const before = cpu.cycles();
    const flags = cpu.run(deadline);
    if (flags & event.stopped) assert.fail('MCU stopped at ' + stamp(pc(cpu)) + ' ' + (cpu.fault ?? ''));
    const after = cpu.cycles();
    if (after < before || after > deadline || !Number.isSafeInteger(after))
      assert.fail('clock out of range ' + before + ' → ' + after + ' / ' + deadline);
    stagnant = after === before ? stagnant + 1 : 0;
    if (stagnant > 8) assert.fail('clock stalled at ' + stamp(pc(cpu)));
    sample?.(after / cpu.cycles_per_us(), flags);
  }
  assert.equal(cpu.cycles(), deadline);
  assert.ok(cpu.debug.retired() > 0);
}

function inputA0(cpu, high) {
  cpu.receive(new Map([[0, high]]), new Map([[0, high ? 3.3 : 0]]), 3.3, cpu.cycles());
}

function word(cpu, address) {
  const bytes = Array.from({length: 4}, (_, i) => cpu.debug.peek(address + i));
  assert.ok(bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255));
  return Buffer.from(bytes).readUInt32LE(0);
}

function output(cpu, pin) {
  const drive = cpu.pad(pin);
  assert.notEqual(drive.low, drive.high, 'pin ' + pin + ' should be driven at ' + stamp(pc(cpu)));
  return drive.high;
}

test('CubeMX F103C8 original · PC14 initialized, reaches main loop and SysTick runs', async t => {
  const cpu = await start(t, 'stock');
  to(cpu, 4500);
  assert.equal(output(cpu, pinC14), false);
  assert.equal(pc(cpu), 0x08000a92);
  const ticks = word(cpu, 0x20000028);
  const before = cpu.debug.retired();
  to(cpu, 14500);
  const delta = word(cpu, 0x20000028) - ticks;
  assert.equal(delta, 10, 'HAL ticks per 10 ms');
  assert.ok(cpu.debug.retired() > before);
  assert.equal(cpu.debug.registers().HCLK, 8_000_000);
});

test('CubeMX F103C8 · HAL GPIOA reads PA0 and drives PA5, two instances remain independent', async t => {
  const first = await start(t, 'led');
  const second = await start(t, 'led');
  for (const [i, high] of [false, true, false].entries()) {
    inputA0(first, high);
    inputA0(second, !high);
    const deadline = (i + 1) * 5000;
    to(first, deadline);
    assert.equal(second.cycles(), (deadline - 5000) * 1000);
    to(second, deadline);
    assert.equal(output(first, 5), high);
    assert.equal(output(second, 5), !high);
  }
});

test('CubeMX F103C8 · HAL USART1 TX at 115200 baud', async t => {
  const cpu = await start(t, 'uart');
  let log = '';
  to(cpu, 10_500, () => { log += cpu.uart(); });
  assert.equal(log, 'Prelude F103 UART1\r\n');
  assert.equal(pc(cpu), 0x08000d9c);
});

test('CubeMX F103C8 · DMA1 channel 1 copies four words, HAL sets PC14 after comparing SRAM', async t => {
  const cpu = await start(t, 'dma');
  to(cpu, 5000);
  assert.equal(word(cpu, 0x2000003c), 2, 'dma_result');
  const values = [0x12345678, 0x13579bdf, 0x2468ace0, 0xfedcba98];
  for (const [i, expected] of values.entries()) {
    assert.equal(word(cpu, 0x2000000c + i * 4), expected);
    assert.equal(word(cpu, 0x20000040 + i * 4), expected);
  }
  assert.equal(pc(cpu), 0x08000e20);
  assert.equal(output(cpu, pinC14), true);
});

test('CubeMX F103C8 · TIM3 CH1 edges on PA6, 1 kHz with 25% duty', async t => {
  const cpu = await start(t, 'tim3');
  let previous = false;
  const rises = [], falls = [];
  to(cpu, 8500, (us, flags) => {
    const pad = cpu.pad(6);
    if (pad.high === previous) return;
    assert.ok(flags & event.pads, 'PWM transition was not reported as a pin event');
    (pad.high ? rises : falls).push(us);
    previous = pad.high;
  });
  t.diagnostic('PA6 edges in µs ' + JSON.stringify({ rises, falls }));
  assert.equal(pc(cpu), 0x08000e96);
  assert.ok(rises.length >= 6);
  for (let i = 1; i < rises.length - 1; i++) {
    const period = rises[i+1] - rises[i];
    const high = falls[i] - rises[i];
    assert.ok(Math.abs(period - 1000) <= 1, 'period ' + period + ' µs');
    assert.ok(Math.abs(high - 250) <= 1, 'high time ' + high + ' µs');
  }
});

test('CubeMX F411VE · original GPIO LED cycle, PA0 debounce and five patterns on PD12–PD15', async t => {
  const cpu = await start(t, 'f411ve');
  const pattern = () => leds.reduce((value, pin, i) => value | (Number(output(cpu, pin)) << i), 0);
  inputA0(cpu, false);
  let now = 4500;
  to(cpu, now);
  assert.equal(pattern(), 1);
  const ticks = word(cpu, 0x20000028);
  for (const expected of [2, 4, 8, 5, 1]) {
    inputA0(cpu, true);
    to(cpu, now += 25_000);
    assert.equal(pattern(), expected);
    inputA0(cpu, false);
    to(cpu, now += 25_000);
    assert.equal(pattern(), expected);
  }
  assert.equal(word(cpu, 0x20000028) - ticks, 250);
  assert.equal(cpu.debug.registers().HCLK, 16_000_000);
});
