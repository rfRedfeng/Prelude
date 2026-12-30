#!/usr/bin/env bash
# Run in an activated ESP-IDF environment. Keep all build artifacts local.
set -eo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-"$here/../../../lab/display/cat"}
mkdir -p "$out"
out=$(cd "$out" && pwd)
export IDF_COMPONENT_MANAGER=0
cmake -S "$here" -B "$out/build" -G Ninja -DIDF_TARGET=esp32c3 -DSDKCONFIG="$out/sdkconfig"
cmake --build "$out/build" --parallel "${JOBS:-4}"
cd "$out/build"
esptool.py --chip esp32c3 merge_bin -o "$out/cat-typing-c3.bin" @flash_args
