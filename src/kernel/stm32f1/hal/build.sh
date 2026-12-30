#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
src=$PWD
python3 sources.py
python3 build-core.py
cd ../../../lab/stm32-f1/hal
export PATH="$PWD/../cross/usr/bin:$PATH"
cp driver/Inc/stm32f1xx_hal_conf_template.h stm32f1xx_hal_conf.h
for name in hal hal-remap hal-wire; do
    opts=()
    if [[ $name == hal-remap ]]; then opts+=(-DREMAP); fi
    if [[ $name == hal-wire ]]; then opts+=(-DWIRE_TEST); fi
    arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -ffreestanding -nostdlib -fdata-sections -ffunction-sections \
        -DSTM32F103xB -DUSE_HAL_DRIVER -I. -Idriver/Inc -Idevice/Include -Icmsis/CMSIS/Core/Include "${opts[@]}" \
        -Wl,--gc-sections,--build-id=none -T"$src/flash.ld" "$src/main.c" \
        device/Source/Templates/{system_stm32f1xx.c,gcc/startup_stm32f103xb.s} \
        driver/Src/stm32f1xx_hal{,_cortex,_dma,_gpio,_i2c,_rcc}.c -lgcc -o "$name.elf"
    arm-none-eabi-objcopy -O binary "$name.elf" "$name.bin"
done
