// Reuse a byte-for-byte copy of the stock SVD on developer kits. The kit
// ships raw DEFLATE streams so no second 160 MB SVD tree is required.
import { existsSync, readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import * as bindings from '../../../lab/upstream/alternate/up/site/vendor/stm32_periph_wasm.js';
import { STM32F4, CHIPS } from '../../../lab/upstream/alternate/up/site/stm32f4.js';

const base = new URL('../../../lab/upstream/alternate/', import.meta.url);
const wasmInit = new Uint8Array(readFileSync(new URL('up/site/vendor/stm32_periph_wasm_bg.wasm', base)));

export { bindings, CHIPS };
export function stock(chip, firmware) {
  const name = CHIPS[chip].svd;
  const raw = new URL('up/site/vendor/' + name, base);
  const svdXml = existsSync(raw) ? readFileSync(raw, 'utf8') :
    inflateRawSync(readFileSync(new URL('../../debug-engines/' + name + '.bin', base))).toString('utf8');
  return STM32F4.create({chip, firmware, wasmInit, bindings, svdXml, tb: false, enable_irqs: true});
}
