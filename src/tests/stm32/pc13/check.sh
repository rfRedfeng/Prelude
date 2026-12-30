#!/usr/bin/env bash
# Build from the public C fixture. Only the host-approved local HAL engine is copied.
set -euo pipefail
cd "$(dirname "$0")/../../.."
src=tests/stm32/pc13
hal=lab/stm32-f1/hal
export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
for name in stm32f103.wasm device/Include/stm32f103xb.h cmsis/CMSIS/Core/Include/core_cm3.h; do
  if [[ ! -s "$hal/$name" ]]; then
    printf '未验证，缺少 %s。请先按 tests/stm32/README.md 准备资源。\n' "$hal/$name" >&2
    exit 2
  fi
done
for tool in arm-none-eabi-gcc arm-none-eabi-objcopy; do
  if ! command -v "$tool" >/dev/null; then
    printf '未验证，缺少交叉编译工具 %s。\n' "$tool" >&2
    exit 2
  fi
done
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp "$hal/stm32f103.wasm" "$work/"
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -ffreestanding -nostdlib -Wall -Wextra -Werror \
  -I"$hal/device/Include" -I"$hal/cmsis/CMSIS/Core/Include" -Wl,--build-id=none \
  -Tkernel/stm32f1/firmware/flash.ld "$src/led.c" -o "$work/pc13.elf"
arm-none-eabi-objcopy -O binary "$work/pc13.elf" "$work/pc13.bin"
node cli/cosim.mjs verify --resources "$work" --circuit "$src/circuit.json" \
  --assets "$src/assets.json" --case "$src/case.json" > "$work/cli.json" || {
    head -c 2000 "$work/cli.json" >&2
    exit 1
  }
node "$src/check.mjs" "$work"
