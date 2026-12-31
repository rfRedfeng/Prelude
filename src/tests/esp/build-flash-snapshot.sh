#!/usr/bin/env bash
# Run with Rust's wasm32-unknown-unknown target and ESP-IDF 5.5.6 for C3/S3.
# Use "core" or "firmware" to rebuild just one set of local test assets.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
out="$root/lab/esp-flash-core"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mode=${1:-all}
case "$mode" in
    all|core|firmware) ;;
    *) echo 'Usage: bash tests/esp/build-flash-snapshot.sh [core|firmware]' >&2; exit 2 ;;
esac
mkdir -p "$out"
if [[ $mode != firmware ]]; then
    if [[ -d "$root/lab/c3-core/rustup/toolchains" && -x "$root/lab/c3-core/cargo/bin/cargo" ]]; then
        export RUSTUP_HOME="$root/lab/c3-core/rustup" CARGO_HOME="$root/lab/c3-core/cargo"
        export PATH="$CARGO_HOME/bin:$PATH"
    fi
    # Keep build.py's normal outputs and the pinned legacy assets intact.
    mkdir -p "$work/kernel/ESP" "$work/lab/c3-core"
    cp -r "$root/kernel/ESP/cpu" "$work/kernel/ESP/"
    cp "$root/kernel/ESP/"{spi_patch,i2c_patch}.py "$work/kernel/ESP/"
    cp "$root/lab/c3-core/core.tar.gz" "$work/lab/c3-core/"
    for chip in c3 s3; do
        python3 "$work/kernel/ESP/cpu/build.py" "$chip" --flash-snapshot
        cp "$work/lab/c3-core/$chip.wasm" "$out/"
    done
fi
if [[ $mode == core ]]; then exit 0; fi

export IDF_COMPONENT_MANAGER=0
for chip in c3 s3; do
    mkdir -p "$work/$chip/main"
    cd "$work/$chip"
    cat > CMakeLists.txt <<'EOF'
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
idf_build_set_property(MINIMAL_BUILD ON)
project(persist)
EOF
    cat > sdkconfig.defaults <<'EOF'
CONFIG_APP_REPRODUCIBLE_BUILD=y
CONFIG_ESPTOOLPY_FLASHSIZE_2MB=y
CONFIG_FREERTOS_HZ=100
EOF
    cat > main/CMakeLists.txt <<'EOF'
idf_component_register(SRCS "main.c" INCLUDE_DIRS "." REQUIRES nvs_flash)
EOF
    cat > main/main.c <<'EOF'
#include <stdio.h>
#include "nvs_flash.h"
#include "nvs.h"
void app_main(void) {
    nvs_handle_t h;
    uint32_t value = 0;
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(nvs_open("storage", NVS_READWRITE, &h));
    esp_err_t err = nvs_get_u32(h, "counter", &value);
    if (err != ESP_ERR_NVS_NOT_FOUND) ESP_ERROR_CHECK(err);
    ESP_ERROR_CHECK(nvs_set_u32(h, "counter", value + 1));
    ESP_ERROR_CHECK(nvs_commit(h));
    nvs_close(h);
    printf("count=%lu\n", (unsigned long)value + 1);
}
EOF
    cmake -S . -B build -G Ninja -DIDF_TARGET="esp32$chip"
    cmake --build build --parallel 5
    (cd build && esptool.py --chip "esp32$chip" merge_bin -o "$out/$chip-nvs.bin" @flash_args)
done
