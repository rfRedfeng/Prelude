#!/usr/bin/env bash
# Run in an activated ESP-IDF environment. Keep all build artifacts local.
set -eo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-"$here/../../../lab/release15/pwm/joint"}
case "${2:-original}" in
  original) layout=OFF; image=pwm-breath-sht31-c3.bin ;;
  layout) layout=ON; image=pwm-layout-c3.bin ;;
  *) echo 'Choose original or layout' >&2; exit 2 ;;
esac
mkdir -p "$out"
out=$(cd "$out" && pwd)
export IDF_COMPONENT_MANAGER=0
cmake -S "$here" -B "$out/build" -G Ninja -DPWM_LAYOUT="$layout" -DIDF_TARGET=esp32c3 -DSDKCONFIG="$out/sdkconfig"
cmake --build "$out/build" --parallel "${JOBS:-4}"
cd "$out/build"
esptool.py --chip esp32c3 merge_bin -o "$out/$image" @flash_args
