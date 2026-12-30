import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validate } from '../../cli/index.mjs';
import { target } from '../../kernel/stm32f1/target.ts';
import { verify } from '../../verification/index.mjs';

const root = process.argv[2];
const read = name => readFile(join(root, name + '.bin'));
const json = async path => JSON.parse(await readFile(path, 'utf8'));

// A .bin has no ELF CPU attributes. This is the same program for all three CPUs.
const idle = await read('idle-m3');
assert.deepEqual(idle, await read('idle-m4'));
assert.deepEqual(idle, await read('idle-m33'));
target.inspect(idle);
console.log('M3 / M4 / M33 空循环镜像相同，共', idle.length, '字节');

// Confirm rejection by the production CLI path, with the same F103 circuit and
// firmware hashes as a real request. No registration or processor substitutions.
const circuit = await json('core/circuit/examples/button.json');
const scenario = await json('examples/verification/button.case.json');
const manifest = await json('examples/headless/button.assets.json');
await copyFile('lab/stm32-f1/hal/stm32f103.wasm', join(root, 'stm32f103.wasm'));
for (const [name, declared, stack, clock] of [
  ['f401', 'stm32f401re', 0x20018000, '0x40023830'],
  ['c562', 'stm32c562re', 0x20020000, '0x44020c8c'],
]) {
  const full = await read(name);
  assert.equal(full.readUInt32LE(0), stack);
  assert.throws(() => target.inspect(full), /栈顶/);

  const small = name + '-small';
  const bytes = await read(small);
  assert.equal(bytes.readUInt32LE(0), 0x20001000);
  assert.deepEqual(bytes.subarray(4), full.subarray(4));
  const assets = structuredClone(manifest);
  const image = assets.resources.find(r => r.id === 'button.bin');
  image.id = assets.firmware[0].asset = small + '.bin';
  image.sha256 = createHash('sha256').update(bytes).digest('hex');
  const data = { circuit, assets, case: scenario };
  assets.firmware[0].target = declared;
  await assert.rejects(validate(data, { root }), /目标不匹配/);
  assets.firmware[0].target = target.id;
  // Deliberately mislabel the image as F103. A valid vector table only proves
  // structural compatibility. A register access must not produce a silent pass.
  await validate(data, { root });
  const report = await verify(data, { root });
  assert.equal(report.status, 'unverified', report.error?.message);
  assert.ok(report.error.message.toLowerCase().includes(clock), report.error.message);
  console.log(declared, '全栈顶及跨目标声明已拒绝，小栈顶误标可通过向量预检，执行在', clock, '中止，结果', report.status);
}
