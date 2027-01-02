import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createEnvironment, installPassives, createAssembler } from '../../../core/api/index.ts';
import { espModels } from '../../../kernel/ESP/esp.ts';
import { familyPackages } from '../../../kernel/families/index.ts';
import { espPackage } from '../../../kernel/ESP/package.ts';

const asset = name => readFileSync(new URL('../../../lab/upstream/esp/fixtures/' + name, import.meta.url));
const packages = [espPackage('C3'), espPackage('S3'), ...familyPackages(new Set(espModels.map(m => m.id)))];
for (const pkg of packages) {
  const key = pkg.backend.assets[0].split('.')[0];
  test(key + ' · 3V3 断电停机和重复冷启动', async t => {
    const circuit = JSON.parse(asset(key + '.json'));
    const { firmware } = JSON.parse(asset(key + '.assets.json'));
    circuit.parts.push({uid:'J1',ref:'J1',profile:'prelude.rail',version:1,terminals:{NET:'3V3'},power:{volts:3.3}});
    const models = createEnvironment();
    installPassives(models);
    models.installProcessor(pkg);
    const s = await createAssembler({ models }).createSession({ circuit, firmware, asset });
    t.after(() => s.stop());
    let us = 0;
    const step = () => { s.advanceTo(us += 200); return s.observe().controllers.U1; };
    const toggle = value => s.setInput({uid:'J1',name:'closed',value});
    let off = step();
    assert.equal(off.instructions, 0);
    for (let i=1; i<=2; i++) {
      toggle(true);
      const live = step();
      assert.equal(live.registers['POWER.on'], 1);
      assert.equal(live.registers['POWER.restarts'], i);
      assert.ok(live.instructions > off.instructions);
      toggle(false);
      off = step();
      assert.equal(off.registers['POWER.on'], 0);
      assert.equal(off.instructions, live.instructions);
    }
  });
}
