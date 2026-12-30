#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=lab/stm32-f1
mkdir -p "$out"
if [[ ! -f "$out/core.tgz" ]]; then
    curl --fail --show-error --location --max-time 120 \
        https://registry.npmjs.org/stm32f1-emu/-/stm32f1-emu-3.3.0.tgz -o "$out/core.tmp"
    mv "$out/core.tmp" "$out/core.tgz"
fi
node --input-type=module <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const hash = createHash('sha512').update(readFileSync('lab/stm32-f1/core.tgz')).digest('base64');
if (hash !== 'Td/JRHGOTTZHjLxBNwbRgSQQ3jA2a9wF+BjwwPRuQdHy14M7DD7KEqd9VaZ406PK/LCBysJVZ6KX6zrt4q2rdw==')
    throw Error('stm32f1-emu@3.3.0 归档校验失败，请检查 lab/stm32-f1/core.tgz');
JS
tar -xzf "$out/core.tgz" -C "$out" package/pkg/{LICENSE,stm32_bluepill_wasm.js,stm32_bluepill_wasm_bg.wasm}
node kernel/stm32f1/prepare.mjs
bash kernel/stm32f1/build.sh
node kernel/stm32f1/acceptance.test.mjs
if [[ ${1:-} == --browser ]]; then python3 kernel/stm32f1/browser-check.py; fi
