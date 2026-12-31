// Independent upstream reference (stock Wasm + glue) vs the public TimedChip adapter.
// This suite requires build.py's fixtures and the checked upstream archive.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { event } from '../../../kernel/port.ts';
import { stock, bindings, CHIPS } from './upstream.mjs';

const base = new URL('../../../lab/upstream/alternate/', import.meta.url);
const binary = name => new Uint8Array(readFileSync(new URL(name, base)));
const json = name => JSON.parse(readFileSync(new URL(name, base)));
const manifest = json('probes/manifest.json');
const stockOnly = process.argv.includes('--stock');
const portOnly = process.argv.includes('--prelude');
assert(!(stockOnly && portOnly));
const boot = stockOnly ? undefined : (await import('../../../kernel/stm32/machine/st.ts')).bootMachine;
const assets = new Map();
async function asset(name) {
  if (!assets.has(name)) assets.set(name, await readFile(new URL('../../debug-engines/' + name, base)));
  return assets.get(name);
}
const wanted = new Set(process.argv.slice(2).filter(arg => !arg.startsWith('--')));
for (const key of wanted) assert(Object.hasOwn(CHIPS, key), key);
assert.deepEqual(Object.keys(manifest).sort(), Object.keys(CHIPS).sort());
assert.equal(Object.keys(manifest).length, 54);

async function reference(chip, firmware) {
  // Let the pinned upstream facade pick the chip's own SVD and memory layout.
  // tb:false gives instruction boundaries instead of translated block exits.
  const mcu = await stock(chip, firmware);
  const emu = mcu._emu;
  return {
    pc: () => mcu.getPc() & ~1,
    sp: () => mcu.getSp(),
    input: value => bindings.gpio_set_input(0, 0, value),
    output: () => bindings.gpio_read_output(0, 5),
    ram: address => mcu.read32(address),
    run(n) {
      const step = emu.step(n);
      assert.equal(step.stopped, false);
      return step.instCount;
    },
    uart: () => {
      const bytes = emu.drainUart();
      return typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString();
    },
    free: () => mcu.close(),
  };
}

async function prelude(chip, firmware) {
  const mcu = await boot(chip, firmware, asset);
  const debug = mcu.debug;
  assert.ok(debug);
  assert.equal(mcu.cycles_per_us(), 1000);
  let events = 0;
  return {
    pc: () => debug.pc(),
    sp: () => debug.registers().SP,
    input: value => mcu.receive(new Map([[0, value]]), new Map([[0, value ? 3.3 : 0]]), 3.3),
    output() {
      assert.ok(events & event.pads, 'no pin event after PA0 input change');
      assert.equal(mcu.pinConfiguration(0).mode, 'input');
      assert.equal(mcu.pinConfiguration(5).mode, 'output');
      const pad = mcu.pad(5);
      assert.notEqual(pad.high, pad.low, 'PA5 should drive a defined level');
      return pad.high;
    },
    ram: address => Buffer.from(Array.from({ length: 4 }, (_, i) => debug.peek(address + i))).readUInt32LE(),
    run(n) {
      // The engine clocks the shared circuit in nanoseconds, not instructions.
      // The first sample is a genuine single step. Bulk GPIO checks wait
      // to the same absolute time without assuming a fixed CPU frequency.
      const target = n === 1 ? debug.nextInstruction() : mcu.cycles() + n * mcu.cycles_per_us();
      assert.ok(Number.isSafeInteger(target));
      events = 0;
      if (n === 1) {
        const start = debug.pc();
        const hz = debug.registers().HCLK;
        assert.equal(target, Math.ceil(1e9 / hz));
        assert.equal(mcu.run(target - 1), 0);
        assert.equal(mcu.cycles(), target - 1);
        assert.equal(debug.retired(), 0);
        assert.equal(debug.pc(), start);
        assert.equal(debug.nextInstruction(), target);
      }
      while (mcu.cycles() < target) {
        const before = mcu.cycles();
        events |= mcu.run(target);
        assert.equal(events & event.stopped, 0);
        assert.ok(mcu.cycles() > before && mcu.cycles() <= target);
      }
      return debug.retired();
    },
    uart: () => mcu.uart(),
    free: () => mcu.free(),
  };
}

async function inspect(factory, chip, spec, firmware) {
  const cpu = await factory(chip, firmware);
  try {
    const ram = spec.ram_start;
    assert.equal(cpu.pc(), firmware.readUInt32LE(4) & ~1);
    assert.equal(cpu.sp(), ram + spec.ram_bytes);
    assert.equal(cpu.run(1), 1);
    const pc = cpu.pc();
    assert.notEqual(pc, firmware.readUInt32LE(4) & ~1);
    const states = [];
    for (const input of [false, true, false]) {
      cpu.input(input);
      const count = cpu.run(factory === reference ? 1024 : 2048);
      assert.ok(count > (states.at(-1)?.count ?? 1), 'instruction progress');
      assert.equal(cpu.ram(ram), spec.tag, 'chip-specific SRAM marker');
      assert.equal(cpu.ram(ram + 8), Number(input), 'firmware read PA0');
      const pin = cpu.output();
      assert.equal(pin, input, 'GPIOA output PA5');
      states.push({ count, pin });
    }
    assert.ok(cpu.ram(ram + 4) > 0, 'firmware observed SysTick COUNTFLAG');
    return { pc, pins: states.map(s => s.pin) };
  } finally { cpu.free(); }
}

for (const [chip, spec] of Object.entries(manifest)) {
  if (wanted.size && !wanted.has(chip)) continue;
  test(chip + ' · reset, single step, SRAM, SysTick, PA0 → PA5', async () => {
    const bytes = readFileSync(new URL('probes/' + chip + '.bin', base));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), spec.sha256);
    const expected = portOnly ? null : await inspect(reference, chip, spec, bytes);
    if (stockOnly) return;
    const actual = await inspect(prelude, chip, spec, bytes);
    if (expected) assert.deepEqual(actual, expected);
  });
}

// Unmodified upstream test binaries. The DMA case exercises FIFO/DBM
// register behaviour, not a claim of end-to-end data transfer.
for (const [guest, marker] of [
  ['gap10_dma', 'DMA GAP10 OK'],
  ['tim_deadtime_test', 'TIM DT all PASS'],
]) {
  const chip = 'stm32f407';
  if (wanted.size && !wanted.has(chip)) continue;
  test(chip + ' · upstream ' + guest + ' over UART', async () => {
    const image = binary('up/firmware/' + guest + '/' + guest + '.bin');
    for (const factory of [reference, prelude]) {
      if ((factory === reference && portOnly) || (factory === prelude && stockOnly)) continue;
      const cpu = await factory(chip, image);
      try {
        let log = '';
        for (let i = 0; i < 100 && !log.includes(marker) && !log.includes('FAIL'); i++) {
          cpu.run(factory === reference ? 10000 : 625);
          log += cpu.uart();
        }
        assert.ok(log.includes(marker) && !log.includes('FAIL'), factory.name + ': ' + log.slice(-300));
      } finally { cpu.free(); }
    }
  });
}
