#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
cmake -S . -B out -G Ninja -DIDF_TARGET=esp32c3 -DSDKCONFIG="$PWD/out/sdkconfig"
cmake --build out --parallel "${JOBS:-2}"
(cd out && python3 -m esptool --chip esp32c3 merge_bin -o flash-id.bin @flash_args)
