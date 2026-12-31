#!/usr/bin/env bash
# Copy the production closure only. No plugin source, graph fixtures or HTML in this directory.
set -euo pipefail
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
mkdir -p "$d"/{tests/{baseline,runtime},examples/baseline/button,kernel/stm32f1/hal,sensor-sdk,lab/stm32-f1/hal}
cp -R core "$d/"
cp kernel/{port,sdk}.ts "$d/kernel/"
cp -R kernel/stm32 "$d/kernel/"
cp kernel/stm32f1/*.ts "$d/kernel/stm32f1/"
cp kernel/stm32f1/hal/*.ts "$d/kernel/stm32f1/hal/"
cp sensor-sdk/*.mjs "$d/sensor-sdk/"
cp tests/runtime/session.test.mjs "$d/tests/runtime/"
cp tests/baseline/judge.mjs "$d/tests/baseline/"
cp examples/baseline/versions.json "$d/examples/baseline/"
cp examples/baseline/button/cases.json "$d/examples/baseline/button/"
cp lab/stm32-f1/{button.bin,stm32f1.wasm,instantiate.mjs} "$d/lab/stm32-f1/"
cp lab/stm32-f1/hal/stm32f103.wasm "$d/lab/stm32-f1/hal/"
cd "$d"
node --test --test-isolation=none tests/runtime/session.test.mjs
