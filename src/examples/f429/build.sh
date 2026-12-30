#!/usr/bin/env bash
# Compile our small teaching exercises. All outputs stay in the local lab.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=lab/stm32-f4
src=experiments/stm32-families/course
arm=${CROSS_COMPILE:-arm-none-eabi-}
if ! command -v "${arm}gcc" >/dev/null; then
    export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
mkdir -p "$work"
if [[ ! -s "$work/stm32f429.wasm" ]]; then python3 kernel/stm32f4/cpu/build.py; fi
for variant in normal one-output corrupt; do
    flags=()
    case "$variant" in
        one-output) flags=(-DONE_OUTPUT) ;;
        corrupt) flags=(-DCORRUPT) ;;
    esac
    "${arm}gcc" -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -Wall -Wextra -Werror \
        -ffreestanding -nostdlib -Wl,--build-id=none,--defsym=ram_bytes=65536 \
        -T"$src/../flash.ld" "${flags[@]}" "$src/steps.S" "$src/functions.c" -o "$work/$variant.elf"
    "${arm}objcopy" -O binary "$work/$variant.elf" "$work/$variant.bin"
    "${arm}nm" --defined-only "$work/$variant.elf" > "$work/$variant.nm"
    "${arm}objdump" -d --no-show-raw-insn "$work/$variant.elf" > "$work/$variant.dis"
done
node examples/f429/assets.mjs "$work" normal one-output corrupt
