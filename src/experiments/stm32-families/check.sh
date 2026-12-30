#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
src=experiments/stm32-families
if [[ $# -gt 1 || ( $# == 1 && $1 != --gpio ) ]]; then
    echo "用法：bash $src/check.sh [--gpio]" >&2
    exit 2
fi
if ! command -v arm-none-eabi-gcc >/dev/null; then
    export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
arm-none-eabi-gcc --version | sed -n '1p'
build() {
    local name=$1 cpu=$2 ram=$3 macro=$4
    arm-none-eabi-gcc -mcpu="cortex-$cpu" -mthumb -mfloat-abi=soft -Os -ffreestanding -nostdlib \
        -D"$macro" -Wl,--build-id=none,--defsym=ram_bytes="$ram" -T"$src/flash.ld" "$src/probe.c" -o "$work/$name.elf"
    arm-none-eabi-objcopy -O binary "$work/$name.elf" "$work/$name.bin"
    local isa
    isa=$(LC_ALL=C arm-none-eabi-readelf -A "$work/$name.elf" | awk '/Tag_CPU_arch:/ {print $2}')
    case "$cpu/$isa" in
        m3/v7|m4/v7E-M|m33/v8-M.mainline) printf '%s %s\n' "$name" "$isa" ;;
        *) echo "ELF 架构不符 $name $isa" >&2; exit 1 ;;
    esac
}
for arch in m3 m4 m33; do build "idle-$arch" "$arch" 4096 IDLE; done
build f401 m4 98304 STM32F401xE
build c562 m33 131072 STM32C562xx
# Intentionally constrained stack, valid for both profiles and F103.
build f401-small m4 4096 STM32F401xE
build c562-small m33 4096 STM32C562xx
node "$src/check.mjs" "$work"
if [[ ${1:-} == --gpio ]]; then
    node "$src/gpio.mjs" "$work"
fi
