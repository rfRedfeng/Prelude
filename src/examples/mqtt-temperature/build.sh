#!/usr/bin/env bash
# Run after loading the ESP-IDF 5.5.6 environment. Keep generated binaries local.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
out=${COSIM_UART_DIR:-"$src/../../lab/mqtt-thermal"}
mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r "$src"/main "$src"/CMakeLists.txt "$src"/sdkconfig.defaults "$src"/version.txt "$work/"
cd "$work"
export IDF_COMPONENT_MANAGER=0
for target in at map text; do
    mapping=OFF
    raw=OFF
    if [[ "$target" == map ]]; then mapping=ON; fi
    if [[ "$target" == text ]]; then raw=ON; fi
    cmake -S . -B build -G Ninja -DIDF_TARGET=esp32c3 -DMQTT_MAPPING="$mapping" -DUART_TEXT="$raw"
    cmake --build build --parallel 5
    (cd build && esptool.py --chip esp32c3 merge_bin -o "$out/$target.bin" @flash_args)
done
