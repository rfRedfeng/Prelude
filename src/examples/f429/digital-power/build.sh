#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
arm=${CROSS_COMPILE:-arm-none-eabi-}
out=lab/stm32-f4
mkdir -p "$out"
"${arm}gcc" -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -DPRELUDE_PID_VIRTUAL -Os -Wall -Wextra -Werror -ffreestanding -nostdlib \
  -Wl,--build-id=none,--defsym=ram_bytes=196608 -Texperiments/stm32-families/flash.ld examples/f429/digital-power/buck.c -o "$out/buck.elf"
"${arm}objcopy" -O binary "$out/buck.elf" "$out/buck.bin"
"${arm}objcopy" -O ihex "$out/buck.elf" "$out/buck.hex"
