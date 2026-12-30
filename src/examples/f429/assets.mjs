// Generate a resource declaration from local build outputs. No firmware is embedded in the circuit.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [, , root, ...variants] = process.argv;
for (const variant of variants) {
  const asset = variant + '.bin';
  const resources = [asset, 'stm32f429.wasm'].map(id => ({ id,
    sha256: createHash('sha256').update(readFileSync(join(root, id))).digest('hex') }));
  writeFileSync(join(root, variant + '.assets.json'), JSON.stringify({ version: 1,
    firmware: [{ uid: 'U1', target: 'stm32f429ig', engine: 'stm32f4.course', asset }], resources }, null, 2) + '\n');
}
