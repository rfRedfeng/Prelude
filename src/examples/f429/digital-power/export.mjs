import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fixture } from './circuit.mjs';
const dir = new URL('../../../lab/stm32-f4/', import.meta.url);
const { circuit, firmware } = fixture();
const resources = [firmware[0].asset, 'stm32f429.wasm'].map(id => ({
  id, sha256: createHash('sha256').update(readFileSync(new URL(id, dir))).digest('hex'),
}));
const save = (name, data) => writeFileSync(new URL(name, dir), JSON.stringify(data, null, 2) + '\n');
save('buck.circuit.json', circuit);
save('buck.assets.json', { version: 1, firmware, resources });
