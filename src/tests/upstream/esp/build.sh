#!/usr/bin/env bash
# Run from an active ESP-IDF environment. The project tree stays clean.
set -euo pipefail
: "${IDF_PATH:?Activate ESP-IDF first}"
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../../lab/upstream/esp"
if [[ ${BUS_PROBE:-0} == 1 ]]; then out="$out/buses"; fi
case ${BUS_PROBE:-0} in hardware|extended) out="$out/$BUS_PROBE" ;; esac
export IDF_COMPONENT_MANAGER=0
if [[ $# -eq 0 ]]; then set -- c6 classic c5 p4; fi
for key in "$@"; do
    case "$key" in
        c3|s3|c5|c6|s31|p4) target=esp32$key ;;
        p4rev3|p4rev3-hello) target=esp32p4 ;;
        classic) target=esp32 ;;
        *) echo "Unknown target $key" >&2; exit 1 ;;
    esac
    dir="$out/$key"
    mkdir -p "$dir"
    if [[ "$key" == p4rev3-hello ]]; then
        hello="$IDF_PATH/examples/get-started/hello_world"
        cp -r "$hello/CMakeLists.txt" "$hello/main" "$dir/"
        echo CONFIG_APP_REPRODUCIBLE_BUILD=y > "$dir/sdkconfig.defaults"
    else
        cp -r "$here/firmware/." "$dir/"
        if [[ ${BUS_PROBE:-0} == 1 ]]; then cp "$here/bus.c" "$dir/main/main.c"; fi
        if [[ ${BUS_PROBE:-0} == hardware || ${BUS_PROBE:-0} == extended ]]; then
            cp "$here/$BUS_PROBE.c" "$dir/main/main.c"
            sed -i "s/esp_driver_gpio esp_timer/esp_driver_spi esp_driver_i2c esp_driver_uart/" "$dir/main/CMakeLists.txt"
        fi
        if [[ "$key" == p4rev3 ]]; then rm -f "$dir/sdkconfig.defaults.esp32p4"; fi
    fi
    cmake -S "$dir" -B "$dir/build" -G Ninja -DIDF_TARGET="$target"
    cmake --build "$dir/build" --parallel "${JOBS:-6}"
    (cd "$dir/build" && python -m esptool --chip "$target" merge_bin -o "$out/$key.bin" @flash_args)
done
