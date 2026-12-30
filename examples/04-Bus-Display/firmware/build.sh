#!/usr/bin/env bash
# Freestanding Cortex-M4 firmware. No vendor headers or binary libraries.
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=${1:-src/lab/prelude-examples}
module=examples/04-Bus-Display/firmware
arm=${CROSS_COMPILE:-arm-none-eabi-}
version=$(tr -d '\r\n' < "$module/version.txt")
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo '固件版本无效' >&2; exit 1; }
mkdir -p "$out"
"${arm}gcc" -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -Wall -Wextra -Werror \
  -ffreestanding -nostdlib -Wl,--build-id=none -Tsrc/examples/f429/generator/flash.ld \
  -DPRELUDE_BUS_DISPLAY=1 "-DPRELUDE_VERSION=\"$version\"" -I"$module" \
  src/examples/f429/sensor-buses/buses.c -o "$out/f429-bus-display.elf"
"${arm}objcopy" -O binary "$out/f429-bus-display.elf" "$out/f429-bus-display.bin"
sha256sum "$out/f429-bus-display.bin"
