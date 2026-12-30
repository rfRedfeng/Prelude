#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=${1:-lab/stm32-f4}
arm=${CROSS_COMPILE:-arm-none-eabi-}
mkdir -p "$out"
"${arm}gcc" -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -Wall -Wextra -Werror \
  -ffreestanding -nostdlib -Wl,--build-id=none \
  -Texamples/f429/generator/flash.ld examples/f429/generator/edges.c -o "$out/generator-exti.elf"
"${arm}objcopy" -O binary "$out/generator-exti.elf" "$out/generator-exti.bin"
if [[ ! -s "$out/stm32f429.wasm" ]]; then cp lab/stm32-f4/stm32f429.wasm "$out/"; fi
node examples/f429/assets.mjs "$out" generator-exti
