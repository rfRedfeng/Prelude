#!/usr/bin/env bash
# Compile the same firmware as the integration test and close only PA9-PA10.
set -euo pipefail
cd "$(dirname "$0")/../../.."
work=lab/stm32-f4
mkdir -p "$work"
if [[ ! -s "$work/stm32f429.wasm" ]]; then python3 kernel/stm32f4/cpu/build.py; fi
arm=${CROSS_COMPILE:-arm-none-eabi-}
if ! command -v "${arm}gcc" >/dev/null; then
    export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
for variant in devices clock-led; do
    source=lesson
    if [[ $variant == clock-led ]]; then source=time; fi
    "${arm}gcc" -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -Os -Wall -Wextra -Werror \
        -ffreestanding -nostdlib -Wl,--build-id=none,--defsym=ram_bytes=196608 \
        -Texperiments/stm32-families/flash.ld "examples/f429/devices/$source.c" -o "$work/$variant.elf"
    "${arm}objcopy" -O binary "$work/$variant.elf" "$work/$variant.bin"
done

node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const dir = 'lab/stm32-f4/';
const write = (file, data) => writeFileSync(dir + file, JSON.stringify(data, null, 2) + '\n');
const circuit = JSON.parse(readFileSync('examples/f429/circuit.json', 'utf8'));
const pins = circuit.parts.find(p => p.uid === 'U1').terminals;
if (pins.PA9 !== 'TX' || pins.PA10 !== 'RX') throw Error('请检查课程底板的串口接线');
pins.PA10 = pins.PA9;
write('devices.circuit.json', circuit);
JS
node examples/f429/assets.mjs "$work" devices clock-led
