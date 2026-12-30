#!/usr/bin/env bash
# Build development copies without replacing the shipped, hash-pinned images.
set -euo pipefail
cd "$(dirname "$0")"
dest=../../../lab/firmware-rebuild
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
export IDF_COMPONENT_MANAGER=0
for tuple in environment:esp32c3:environment thermal-s3:esp32s3:temperature-led-s3; do
    IFS=: read -r src chip stem <<< "$tuple"
    out="$dest/$src"
    cmake -S "$src" -B "$out" -G Ninja -DIDF_TARGET="$chip" -DSDKCONFIG="$out/sdkconfig"
    cmake --build "$out" --parallel 4
    (cd "$out" && python3 -m esptool --chip "$chip" merge_bin -o "../$stem.bin" @flash_args)
done
prefix=${RISCV_PREFIX:-riscv32-esp-elf-}
"${prefix}as" -march=rv32imc_zicsr -mabi=ilp32 -o "$dest/leds.o" leds.S
"${prefix}ld" -m elf32lriscv -Ttext=0x40380000 -e _start -o "$dest/leds.elf" "$dest/leds.o"
python3 -m esptool --chip esp32c3 elf2image -o "$dest/leds.bin" "$dest/leds.elf"
sha256sum "$dest"/*.bin
