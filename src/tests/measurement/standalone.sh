#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
mkdir -p "$d"/{tests/{baseline,measurement},examples/baseline/{thermal,faults,wire},kernel/stm32f1/hal,sensor-sdk/examples,lab/stm32-f1/hal}
cp -R core "$d/"
cp kernel/{port,sdk}.ts "$d/kernel/"
cp -R kernel/stm32 "$d/kernel/"
cp kernel/stm32f1/*.ts "$d/kernel/stm32f1/"
cp kernel/stm32f1/hal/*.ts "$d/kernel/stm32f1/hal/"
cp sensor-sdk/*.mjs "$d/sensor-sdk/"
cp sensor-sdk/examples/sht31.binding.json "$d/sensor-sdk/examples/"
cp tests/measurement/*.test.mjs "$d/tests/measurement/"
cp tests/baseline/judge.mjs "$d/tests/baseline/"
cp examples/baseline/versions.json "$d/examples/baseline/"
for group in thermal faults wire; do
  cp "examples/baseline/$group/cases.json" "$d/examples/baseline/$group/"
done
cp examples/baseline/wire/receiver.mjs "$d/examples/baseline/wire/"
cp lab/stm32-f1/hal/{hal.bin,hal-wire.bin,stm32f103.wasm} "$d/lab/stm32-f1/hal/"
cd "$d"
node --test --test-isolation=none tests/measurement/*.test.mjs
