#!/usr/bin/env bash
# Run only the source-controlled teaching probes. No editor, board or student image.
set -euo pipefail
cd "$(dirname "$0")/../../.."
src=experiments/stm32-families/course
if ! command -v arm-none-eabi-gcc >/dev/null; then
    export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
for variant in normal one-output corrupt; do
    flags=()
    case "$variant" in
        one-output) flags=(-DONE_OUTPUT) ;;
        corrupt) flags=(-DCORRUPT) ;;
    esac
    arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -Wall -Wextra -Werror \
        -ffreestanding -nostdlib -Wl,--build-id=none,--defsym=ram_bytes=65536 \
        -T"$src/../flash.ld" "${flags[@]}" "$src/steps.S" "$src/functions.c" -o "$work/$variant.elf"
    arm-none-eabi-objcopy -O binary "$work/$variant.elf" "$work/$variant.bin"
    arm-none-eabi-nm --defined-only "$work/$variant.elf" > "$work/$variant.nm"
done
python3 -B "$src/observe.py" "$work"
node "$src/leds.mjs" "$work/ports.json"
