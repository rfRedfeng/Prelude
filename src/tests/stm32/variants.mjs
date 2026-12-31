import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHost } from '../../cli/assembly.mjs';
import { capabilities } from '../../cli/index.mjs';
import { stm32Parts } from '../../kernel/stm32/parts.ts';

const host = createHost();
const { models, app } = host;
const caps = capabilities(host);
const asset = async name => readFileSync(process.argv[2] + '/' + name);
const source = JSON.parse(readFileSync('core/circuit/examples/button.json'));
const ids = new Set();
for (const spec of stm32Parts) {
  const [def, ...others] = caps.devices.filter(d => d.lcsc === spec.lcsc);
  assert.ok(def && !others.length && !ids.has(def.target), spec.mpn);
  ids.add(def.target);
  const { id, engine, target } = def;
  const t = models.targets.get(id);
  assert.equal(def.mpn, spec.mpn);
  assert.equal(def.footprint, 'LQFP' + spec.count);
  assert.equal(def.imageLimit, spec.flashKiB * 1024);
  assert.equal(def.sramBytes, spec.ramKiB * 1024);
  assert.deepEqual(caps.engines.filter(e => {
    try { models.processors.get(e.id, target); return true; } catch { return false; }
  }).map(e => e.id), [engine]);
  const circuit = structuredClone(source);
  circuit.parts.splice(0, 2);
  const mcu = circuit.parts.find(p => p.uid === 'U1');
  const { pins } = models.definition(id);
  assert.equal(pins.length, spec.count);
  mcu.profile = id;
  const portG = spec.family === 'F103' && spec.count === 144;
  const output = portG ? 'PG15' : 'PA5';
  mcu.terminals = Object.fromEntries(pins.map(({ role, number }) =>
    [role, t.power.includes(+number) ? '3V3' : t.ground.includes(+number) ? 'GND' : role === output ? 'LIGHT' : null]));
  const bin = await asset(portG ? 'f1g.bin' : spec.family === 'F103' ? 'f1.bin' : 'f4.bin');
  bin.writeUInt32LE(0x20000008 + def.sramBytes);
  assert.throws(() => models.targets.bind(mcu, 'io.bin', bin), /SRAM/);
  bin.writeUInt32LE(0x20000000 + def.sramBytes);
  const bytes = Buffer.alloc(def.imageLimit, 0xff);
  bin.copy(bytes);
  const image = models.targets.bind(mcu, 'io.bin', bytes);
  assert.throws(() => models.targets.bind(mcu, 'io.bin', Buffer.concat([bytes, Buffer.alloc(1)])), /过大/);
  await assert.rejects(models.targets.start({ ...mcu, uid: 'U2' }, image, asset), /不匹配/);
  const other = caps.devices.find(d => d.lcsc && d.mpn.startsWith('STM32') && d.engine !== engine);
  await assert.rejects(models.targets.start(mcu, image, asset, other.engine), /不支持/);
  if (engine.endsWith('.density')) {
    const old = spec.family === 'F103' ? 'stm32f103.wasm' : 'stm32f429.wasm';
    await assert.rejects(models.targets.start(mcu, image, () => asset(old)), /缺少分容量引擎/);
  }
  const firmware = [{ uid: mcu.uid, target, engine, asset: 'io.bin' }];
  const session = await app.createSession({ circuit, firmware, asset: name => name === 'io.bin' ? bytes : asset(name) });
  try {
    session.advanceTo(40);
    const sample = session.observe();
    assert.ok(sample.controllers.U1.ports[t.terminals.get(output)].volts > 3, spec.mpn);
    assert.ok(sample.currentsMA.D1 > 3.5, spec.mpn);
    console.log(spec.mpn, engine, output, sample.currentsMA.D1.toFixed(3), 'mA');
  } finally { session.stop(); }
}
assert.equal(ids.size, 30);
