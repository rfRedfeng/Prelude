#!/usr/bin/env bash
# Read-only F103 regression against previously built, locally approved assets.
set -euo pipefail
cd "$(dirname "$0")/../.."
for name in button.bin thermal.bin unsupported.bin instantiate.mjs stm32f1.wasm \
  hal/{hal.bin,hal-remap.bin,hal-wire.bin,stm32f103.wasm}; do
  if [[ ! -s "lab/stm32-f1/$name" ]]; then
    printf '未验证，缺少 %s。请先按 tests/stm32/README.md 准备资源。\n' "$name" >&2
    exit 2
  fi
done

# The two plugin fixtures install distinct defaults for the same processor.
# They must run in separate processes.
node kernel/stm32f1/acceptance.test.mjs
node kernel/stm32f1/hal/acceptance.test.mjs
for suite in stm32 runtime measurement cli verification mcp; do
  node --test --test-isolation=none tests/"$suite"/*.test.mjs
done
node --test --test-isolation=none tests/lceda/runtime.test.mjs
node --test --test-isolation=none tests/parity/entries.test.mjs
if [[ -n ${COSIM_EEXT:-} ]]; then
  node --test --test-isolation=none tests/lceda/package.test.mjs
else
  printf '未指定 COSIM_EEXT，本次不检查安装包。\n'
fi
