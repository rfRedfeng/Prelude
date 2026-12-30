#!/usr/bin/env bash
# One change between builds: EXTI2 listens on PH2 (7) or PB2 (1).
set -euo pipefail
cd "$(dirname "$0")/../../.."
work="${1:-lab/stm32-f4}"
wasm=lab/stm32-f4/stm32f429.wasm
if [[ ! -s "$wasm" ]]; then python3 kernel/stm32f4/cpu/build.py; fi
mkdir -p "$work"
if [[ ! "$wasm" -ef "$work/stm32f429.wasm" ]]; then cp "$wasm" "$work"; fi

arm="${CROSS_COMPILE:-arm-none-eabi-}"
if ! command -v "${arm}gcc" >/dev/null; then
    export PATH="$PATH:$PWD/lab/stm32-f1/cross/usr/bin"
fi
for variant in key-ph2 key-pb2; do
    if [[ "$variant" == key-ph2 ]]; then port=7; else port=1; fi
    "${arm}gcc" -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -Wall -Wextra -Werror \
        -ffreestanding -nostdlib -Wl,--build-id=none,--defsym=ram_bytes=196608 \
        -Texperiments/stm32-families/flash.ld -DEXTI_PORT="$port" \
        examples/f429/io/irq.c -o "$work/$variant.elf"
    "${arm}objcopy" -O binary "$work/$variant.elf" "$work/$variant.bin"
done

node examples/f429/assets.mjs "$work" key-ph2 key-pb2
