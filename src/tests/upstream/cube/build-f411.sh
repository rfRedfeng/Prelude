#!/usr/bin/env bash
# Use an unmodified CubeMX project from 8Altair/GPIO-LED-cycle.
# The project carries its .ioc, C sources and startup but no linker script.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
src="$(realpath "${1:-$root/lab/upstream/cube/f411-project}")"
out="${2:-$root/lab/upstream/cube/rebuild}"
case "$(realpath -m "$out")/" in
    "$src/"*) echo 'Choose an output directory outside the source project' >&2; exit 1 ;;
esac
if [ -n "${NEWLIB:-}" ]; then NEWLIB="$(realpath "$NEWLIB")"; fi
mkdir -p "$out"
cd "$out"
if [[ -e f411ve.elf || -e f411ve.bin ]]; then
    echo 'Existing F411 build, choose a fresh output directory' >&2
    exit 1
fi
if ! command -v arm-none-eabi-gcc >/dev/null; then
    export PATH="$root/lab/stm32-f1/cross/usr/bin:$PATH"
fi
opts=()
if [ -n "${NEWLIB:-}" ]; then
    opts+=("-B$NEWLIB/usr/lib/arm-none-eabi/newlib/thumb/v7e-m/nofp/" "-isystem" "$NEWLIB/usr/include/newlib")
fi
grep -q '^Mcu.CPN=STM32F411VET6' "$src/GPIO.ioc"
export TMPDIR="$PWD"
export LC_ALL=C
hal="$src/Drivers/STM32F4xx_HAL_Driver"
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -g0 -ffunction-sections -fdata-sections \
    "${opts[@]}" -std=gnu11 -DSTM32F411xE -DUSE_HAL_DRIVER \
    -I"$src/Core/Inc" -I"$src/Drivers/CMSIS/Device/ST/STM32F4xx/Include" \
    -I"$src/Drivers/CMSIS/Include" -I"$hal/Inc" -I"$hal/Inc/Legacy" \
    "$src/Core/Startup/startup_stm32f411vetx.s" "$src/Core/Src/"*.c "$hal/Src/"*.c \
    -T"$here/f411ve.ld" -Wl,--build-id=none -Wl,-Map=f411ve.map -Wl,--gc-sections \
    --specs=nano.specs -Wl,--start-group -lc -lm -Wl,--end-group -o f411ve.elf
arm-none-eabi-objcopy -O binary f411ve.elf f411ve.bin
arm-none-eabi-nm -n f411ve.elf >f411ve.nm
arm-none-eabi-objdump -d f411ve.elf >f411ve.dis
sha256sum f411ve.bin
