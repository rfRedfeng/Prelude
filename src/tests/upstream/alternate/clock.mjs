// The guest changes HPRE twice. A long run and a finely sliced run must
// observe both transitions at identical ticks and retire the same code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bootMachine } from '../../../kernel/stm32/machine/st.ts';
import { event } from '../../../kernel/port.ts';
import { stock } from './upstream.mjs';

const root = new URL('../../../lab/', import.meta.url);
const asset = async name => readFileSync(new URL('debug-engines/' + name, root));
const fixture = path => readFileSync(new URL('upstream/alternate/' + path, root));
const tags = JSON.parse(fixture('probes/index.json'));
const ram = 0x20000000;
async function original(chip, bytes) {
  const cpu = await stock(chip, bytes);
  try {
    const status = cpu._emu.step(512);
    assert.ok(!status.stopped && !status.halted);
    const trace = [0, 4, 8, 12].map(offset => cpu.read32(ram + offset) >>> 0);
    assert.equal(trace[0] & 0xf0, 0);
    assert.equal(trace[1] & 0xf0, 0x80);
    assert.equal(trace[2], trace[0]);
    assert.equal(trace[3], tags[chip]);
    return trace;
  } finally { cpu.close(); }
}

async function sliced(chip, bytes, slice) {
  const cpu = await bootMachine(chip, bytes, asset);
  const debug = cpu.debug;
  const end = 100 * cpu.cycles_per_us();
  try {
    const changes = [[0, debug.registers().HCLK]];
    while (cpu.cycles() < end) {
      const start = cpu.cycles();
      const deadline = Math.min(end, start + slice);
      const flags = cpu.run(deadline);
      assert.equal(flags & event.stopped, 0);
      assert.ok(cpu.cycles() > start && cpu.cycles() <= deadline);
      const hz = debug.registers().HCLK;
      if (hz !== changes.at(-1)[1]) changes.push([cpu.cycles(), hz]);
    }
    const data = Buffer.from(Array.from({length: 16}, (_, i) => debug.peek(ram + i)));
    const trace = [0, 4, 8, 12].map(offset => data.readUInt32LE(offset));
    return {changes, trace, retired: debug.retired(), pc: debug.pc()};
  } finally { cpu.free(); }
}

for (const [chip, hz] of [['stm32f103c8', 8e6], ['stm32f407', 16e6]]) {
  test(chip + ' · live RCC AHB divider and 37 ns slice invariance', async t => {
    const bytes = fixture('clock-' + chip + '.bin');
    const trace = await original(chip, bytes);
    const single = await sliced(chip, bytes, Infinity);
    assert.deepEqual(single.trace, trace);
    assert.deepEqual(single.changes.map(([, clock]) => clock), [hz, hz / 2, hz]);
    const fine = await sliced(chip, bytes, 37);
    assert.deepEqual(fine, single);
    t.diagnostic('RCC [ns, Hz] ' + JSON.stringify(fine.changes));
  });
}
