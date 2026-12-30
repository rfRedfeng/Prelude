#!/usr/bin/env bash
# Prove that the CLI runs without the extension or an installed package tree.
set -euo pipefail
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
mkdir -p "$d"/{kernel/stm32f1/hal,sensor-sdk/examples,examples/headless,resources}
cp -R cli core "$d/"
mkdir -p "$d/adapters"
cp -R adapters/transport "$d/adapters/"
cp kernel/{port,sdk,stm32,stm32-install}.ts "$d/kernel/"
cp -R kernel/families kernel/machine "$d/kernel/"
cp kernel/stm32f1/*.ts "$d/kernel/stm32f1/"
cp kernel/stm32f1/hal/*.ts "$d/kernel/stm32f1/hal/"
cp -R kernel/stm32f4 "$d/kernel/"
if [[ -d kernel/esp ]]; then cp -R kernel/esp "$d/kernel/"; fi
if [[ -d verification ]]; then cp -R verification "$d/"; fi
cp sensor-sdk/*.mjs "$d/sensor-sdk/"
cp sensor-sdk/examples/*.binding.json "$d/sensor-sdk/examples/"
cp examples/headless/button.*.json "$d/examples/headless/"
cp lab/stm32-f1/{button.bin,hal/stm32f103.wasm} "$d/resources/"
cd "$d"
args=(--circuit core/circuit/examples/button.json --assets examples/headless/button.assets.json --resources resources)
node cli/cosim.mjs capabilities > caps.json
node cli/cosim.mjs validate "${args[@]}" > validation.json
node cli/cosim.mjs run "${args[@]}" --case examples/headless/button.case.json > samples.json
if node cli/cosim.mjs validate "${args[@]}" --case invalid > bad.json; then exit 1; fi
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = id => JSON.parse(readFileSync(id + '.json'));
assert.equal(read('caps').offline, true);
assert.deepEqual(read('validation').engines, { U1: 'stm32f1.hsi8' });
const { ok, samples, stopped } = read('samples');
assert.ok(ok && stopped);
assert.deepEqual(samples.map(s => s.timeUs), [40, 80, 120, 160]);
assert.deepEqual(samples.map(s => +s.currentsMA.D1.toFixed(3)), [0, 3.514, 1.25, 0]);
assert.equal(read('bad').ok, false);
assert.equal(read('bad').error.code, 'argument');
console.log('独立 CLI 通过，未加载插件、工程图页或 node_modules');
JS
