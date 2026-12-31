#!/usr/bin/env bash
# Offline F103 rebuild. Stage only public sources, test inputs and pinned archives.
set -euo pipefail
cd "$(dirname "$0")/../.."
archives=${COSIM_ARCHIVES:-lab/stm32-f1}
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
out="$work/lab/stm32-f1"
mkdir -p "$out/hal" "$work/bin"
for file in core.tgz hal/{core,device,driver,cmsis}.tgz; do
    [[ -f "$archives/$file" ]] || { echo "未验证，缺少离线归档 $file" >&2; exit 2; }
    cp "$archives/$file" "$out/$file"
done
# sources.py normally fetches a missing archive. Never fetch in this check.
printf '#!/bin/sh\necho "离线重建禁止下载" >&2\nexit 2\n' > "$work/bin/curl"
chmod +x "$work/bin/curl"
export PATH="$work/bin:$PATH"
if ! command -v arm-none-eabi-gcc >/dev/null; then
    export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
if [[ -z ${RUSTC:-} ]] && ! command -v rustc >/dev/null; then
    for compiler in "$PWD"/lab/c3-core/rustup/toolchains/stable-*/bin/rustc; do
        if [[ -x "$compiler" ]]; then export RUSTC="$compiler"; break; fi
    done
fi
node --version
python3 --version
"${RUSTC:-rustc}" --version
arm-none-eabi-gcc --version | sed -n '1p'
arm-none-eabi-objcopy --version | sed -n '1p'

cp --parents -t "$work" \
    core/*/*.ts core/measurement/*.mjs core/measurement/protocols/*.mjs core/circuit/examples/*.json \
    cli/*.mjs verification/*.mjs tools/cosim-mcp/*.mjs adapters/transport/*.ts \
    sensor-sdk/*.mjs sensor-sdk/examples/*.binding.json kernel/{port,sdk}.ts kernel/stm32/*.ts kernel/ESP/*.{ts,json} \
    kernel/families/*.{ts,json} kernel/stm32/machine/{*.ts,*.mts,*.mjs,*.json} \
    kernel/stm32f4/{*.ts,devices/*.ts,io/*.ts} \
    kernel/stm32f1/{*.ts,build.sh,prepare.mjs,firmware/lights.c,firmware/flash.ld} \
    kernel/stm32f1/hal/{*.ts,sources.py,build-core.py,build.sh,cpu.rs,main.c,flash.ld} \
    examples/baseline/{versions,mcp-tools}.json examples/headless/button.*.json examples/verification/*.json \
    tests/{cli,mcp,verification}/*.test.mjs tests/cli/standalone.sh tests/parity/client.mjs
cd "$work"
# Same npm integrity as kernel/stm32f1/check.sh, without its plugin fixtures.
node --input-type=module <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const hash = createHash('sha512').update(readFileSync('lab/stm32-f1/core.tgz')).digest('base64');
if (hash !== 'Td/JRHGOTTZHjLxBNwbRgSQQ3jA2a9wF+BjwwPRuQdHy14M7DD7KEqd9VaZ406PK/LCBysJVZ6KX6zrt4q2rdw==')
    throw Error('stm32f1-emu@3.3.0 归档校验失败');
JS
tar -xzf "$out/core.tgz" -C "$out" package/pkg/{LICENSE,stm32_bluepill_wasm.js,stm32_bluepill_wasm_bg.wasm}
node kernel/stm32f1/prepare.mjs
bash kernel/stm32f1/build.sh
bash kernel/stm32f1/hal/build.sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const { resources } = JSON.parse(readFileSync('examples/baseline/versions.json'));
assert.equal(Object.keys(resources).length, 6);
for (const [name, expected] of Object.entries(resources)) {
    const actual = createHash('sha256').update(readFileSync('lab/stm32-f1/' + name)).digest('hex');
    assert.equal(actual, expected, name);
    console.log('MATCH', actual, name);
}
JS
bash tests/cli/standalone.sh
node --test --test-isolation=none tests/{cli,verification,mcp}/*.test.mjs
