#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
report=
if [[ -n "${POWER_REPORT:-}" ]]; then
  mkdir -p "$(dirname "$POWER_REPORT")"
  report="$(realpath -m "$POWER_REPORT")"
fi
cd src
dir=examples/f429/digital-power
if [[ ! -s lab/stm32-f4/stm32f429.wasm ]]; then
  python3 kernel/stm32f1/hal/sources.py --core-only
  python3 kernel/stm32f4/cpu/build.py
fi
bash "$dir/build.sh"
node "$dir/export.mjs"
node --test --test-isolation=none tests/f429/{devices,digital-power,plants,analysis}.test.mjs tests/circuit/{inlet,plants}.test.mjs
verify_power() {
  node cli/cosim.mjs verify --resources lab/stm32-f4 --circuit lab/stm32-f4/buck.circuit.json --assets lab/stm32-f4/buck.assets.json --case "$dir/buck.case.json"
}
if [[ -n "${report:-}" ]]; then
  verify_power | tee "$report"
else
  verify_power
fi
