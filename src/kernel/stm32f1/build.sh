#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../lab/stm32-f1
mkdir -p "$out"
export PATH="$out/cross/usr/bin:$PATH"
for program in button thermal unsupported; do
    flags=()
    if [[ $program == thermal ]]; then flags+=(-DTHERMAL); fi
    if [[ $program == unsupported ]]; then flags+=(-DUNSUPPORTED); fi
    arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -Wall -Wextra -Werror -ffreestanding -nostdlib \
        -Wl,--build-id=none -Tfirmware/flash.ld "${flags[@]}" firmware/lights.c -o "$out/$program.elf"
    arm-none-eabi-objcopy -O binary "$out/$program.elf" "$out/$program.bin"
done
