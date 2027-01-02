#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
prefix=${CROSS_COMPILE:-arm-none-eabi-}
mkdir -p out
for slots in 1 3; do
    base="out/key-pwm-$((25*slots))"
    "${prefix}gcc" -mcpu=cortex-m3 -mthumb -Os -Wall -Wextra -Werror \
        -ffreestanding -nostdlib -Wl,--build-id=none -DON_SLOTS="$slots" \
        -T../../../../kernel/stm32f1/firmware/flash.ld pwm.c -o "$base.elf"
    "${prefix}objcopy" -O ihex "$base.elf" "$base.hex"
    "${prefix}objcopy" -O binary "$base.elf" "$base.bin"
done
