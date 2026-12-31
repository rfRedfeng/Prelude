// Both engines run identical per-chip binaries. The stock model ORs the
// latch into IDR. Check the exact behaviour of that pinned baseline, then
// require correct open-drain semantics on Prelude, including external ACK.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bootMachine } from '../../../kernel/stm32/machine/st.ts';
import { event } from '../../../kernel/port.ts';
import { CHIPS, bindings, stock } from './upstream.mjs';

const root = new URL('../../../', import.meta.url);
const base = 'lab/upstream/alternate/';
const read = path => readFileSync(new URL(path, root));
const asset = async name => read('lab/debug-engines/' + name);
const fixtures = JSON.parse(read('tests/upstream/alternate/fixtures.json'));
const manifest = JSON.parse(read(base + 'probes/manifest.json'));
const wanted = new Set(process.argv.slice(2));
for (const key of wanted) assert(Object.hasOwn(CHIPS, key), key);
assert.equal(Object.keys(manifest).length, 54);

// Initially both PB6/PB7 are undriven. Input pull-ups must read back high.
// The first two bits control the guest: 2 = input pull-up, 1 = released, 0 = sink.
const sequence = [[2, undefined]];
for (const control of [2, 0, 1, 0, 1]) {
  for (const data of [3, 2, 1, 0, 3]) sequence.push([control, data]);
}

for (const [chip, spec] of Object.entries(manifest)) {
  if (wanted.size && !wanted.has(chip)) continue;
  test(chip + ' · PB6/PB7 pull-up, release and wired low', async () => {
    const name = base + 'open-drain/' + chip + '.bin';
    const bytes = read(name);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), fixtures[name]);
    const orig = await stock(chip, bytes);
    const cpu = await bootMachine(chip, bytes, asset);
    const ram = spec.ram_start;
    const word = offset => Buffer.from(Array.from({length: 4},
        (_, i) => cpu.debug.peek(ram + offset + i))).readUInt32LE();
    try {
      for (const [control, data] of sequence) {
        const levels = new Map([[16, !!(control & 1)], [17, !!(control & 2)]]);
        if (data !== undefined) {
          levels.set(22, !!(data & 1));
          levels.set(23, !!(data & 2));
        }
        for (const [pin, high] of levels) bindings.gpio_set_input(1, pin - 16, high);
        const state = orig._emu.step(1024);
        assert.ok(!state.stopped && !state.halted);
        assert.equal(orig.read32(ram) >>> 0, spec.tag);
        assert.equal(orig.read32(ram + 4), control);
        assert.equal(orig.read32(ram + 8), control === 1 ? 3 : (data ?? 3),
            'upstream latch-OR baseline ' + [control, data]);

        cpu.receive(levels, new Map(Array.from(levels, ([id, level]) => [id, level ? 3.3 : 0])), 3.3, cpu.cycles());
        const deadline = cpu.cycles() + 128 * cpu.cycles_per_us();
        while (cpu.cycles() < deadline) {
          const before = cpu.cycles();
          assert.equal(cpu.run(deadline) & event.stopped, 0);
          assert.ok(cpu.cycles() > before && cpu.cycles() <= deadline);
        }
        assert.equal(word(0), spec.tag);
        assert.equal(word(4), control, 'guest PB0/PB1 control');
        assert.equal(word(8), control === 0 ? 0 : (data ?? 3), 'resolved IDR ' + [control, data]);
        for (const pin of [22, 23]) {
          const config = cpu.pinConfiguration(pin);
          const pad = cpu.pad(pin);
          assert.equal(config.mode, control === 2 ? 'input' : 'output');
          if (control === 2) assert.equal(pad.pullUp, true);
          else assert.equal(config.type, 'open-drain');
          assert.equal(pad.high, false, 'open drain cannot source current');
          assert.equal(pad.low, control === 0);
        }
      }
    } finally {
      orig.close();
      cpu.free();
    }
  });
}
