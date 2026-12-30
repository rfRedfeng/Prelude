#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
for target in f1 f1g f4; do
  case $target in
    f1) flags=(-mcpu=cortex-m3 -DF1) ;;
    f1g) flags=(-mcpu=cortex-m3 -DF1 -DGPIOG) ;;
    f4) flags=(-mcpu=cortex-m4) ;;
  esac
  arm-none-eabi-gcc "${flags[@]}" -mthumb -nostdlib -Wl,--build-id=none,-Ttext=0x08000000,-e,0x08000009 \
    tests/stm32/variants.S -o "$tmp/$target.elf"
  arm-none-eabi-objcopy -O binary "$tmp/$target.elf" "$tmp/$target.bin"
done
if [[ -n ${COSIM_EEXT:-} ]]; then
  unzip -jq "$COSIM_EEXT" 'dist/stm32*.wasm' -d "$tmp"
else
  cp lab/stm32-f1/hal/stm32*.wasm lab/stm32-f4/stm32*.wasm "$tmp"
fi
node tests/stm32/variants.mjs "$tmp"

if [[ -n ${COSIM_EEXT:-} ]]; then
  export PRELUDE_PROFILE="${PRELUDE_PROFILE:-marketplace}"
  export COSIM_STM32_VARIANTS="$tmp" COSIM_F429=1 COSIM_TEST_INTEGRATED=1
  export COSIM_PAGE="$PWD/examples/baseline/plugin/lamps.json" COSIM_THERMAL_PAGE="$PWD/examples/baseline/plugin/thermal.json"
  (cd extension && node --test --test-isolation=none --test-name-pattern='F103RE、F407VG、F429ZI' build/tests/package.test.mjs)
fi
