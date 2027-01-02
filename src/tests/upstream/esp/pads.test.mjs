import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { root } from '../../parity/client.mjs';
import { espModels } from '../../../kernel/ESP/esp.ts';
import { familyPackages } from '../../../kernel/families/index.ts';

const counts = { classic: 35, c5: 29, c6: 31, p4: 55, p4rev3: 55, s31: 60 };
const read = id => readFileSync(join(root, 'lab/debug-engines', id));
for (const { target, backend } of familyPackages(new Set(espModels.map(m => m.id)))) {
  const key = backend.assets[0].split('.')[0];
  test(key + ' · 虚拟转接 GPIO 输入逐位回读', async t => {
    const pins = [...target.terminals.values()];
    assert.deepEqual(pins.slice(0, 3), [2, 4, 5]);
    assert.equal(new Set(pins).size, counts[key]);
    const image = key === 's31' ? readFileSync(join(root, 'lab/upstream/esp/buses/s31.bin')) : readFileSync(join(root, 'lab/upstream/esp/fixtures/', key + '-gpio.bin'));
    const chip = await backend.engine.boot(target.id, image, async id => read(id));
    t.after(() => chip.free());
    if (key === 's31') {
      const end = 115000 * chip.cycles_per_us();
      while (chip.cycles() < end) chip.run(end);
      assert.match(chip.uart(), /BUS light=/);
    }
    for (const bit of [-1, 0, 1, 2, 3, 4, 5, 6, -1]) {
      const expected = i => bit === 6 || bit >= 0 && !!(i & (1 << bit));
      chip.receive(new Map(pins.map(i => [i, expected(i)])), new Map(), 3.3);
      const regs = chip.debug.registers(0);
      for (const i of pins) {
        const bank = regs[i < 32 ? 'GPIO.IN' : 'GPIO.IN1'];
        assert.equal((bank >>> (i % 32)) & 1, Number(expected(i)), 'IO' + i);
        assert.ok(Object.hasOwn(regs, 'PAD.IO' + i));
      }
    }
  });
}
