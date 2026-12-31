#!/usr/bin/env bash
# Recompile the Wasm engines in a separate development checkout. The vendor
# step also regenerates kernel/stm32/machine/{engine.mjs,assets.json,chips.json}.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 tools/prelude/prepare.py --upstream "$@"
export ESP_ROM_DIR="$PWD/lab/esp-rom-elfs"
export WASM_BINDGEN="${WASM_BINDGEN:-$(command -v wasm-bindgen)}"
: "${WASM_BINDGEN:?需要 wasm-bindgen-cli 0.2.126}"
if [[ ! -s lab/upstream/esp/p4rev3-hello.bin ]]; then
    bash tests/upstream/esp/build.sh p4rev3-hello
fi
bash kernel/stm32f1/hal/build.sh
python3 kernel/stm32f1/hal/build-core.py --debug-dir "$PWD/lab/debug-engines"
python3 kernel/stm32f1/hal/build-core.py --variants
python3 kernel/stm32f4/cpu/build.py
python3 kernel/stm32f4/cpu/build.py --variants
python3 kernel/families/build-stm.py --core-only
bash examples/f429/build.sh
bash examples/f429/sensor/build.sh

for target in c3 s3; do
    python3 kernel/esp/cpu/build.py "$target" --debug-dir "$PWD/lab/debug-engines"
done
mkdir -p lab/c3-core/build
cp lab/debug-engines/build/LICENSE lab/c3-core/build/
python3 kernel/families/build-esp.py

# kernel/stm32/machine/build.py builds offline and requires Cargo's registry to be
# populated. Fetch the exact lockfile graph before invoking the build script.
manifest=lab/upstream/dependencies
mkdir -p "$manifest/src"
touch "$manifest/src/lib.rs"
for input in Cargo.toml Cargo.lock; do
    tar -xOzf lab/upstream/alternate/stm32.tgz \
        "stm32-emu-f17ac92af57f3759c33c51e3f2dd080ded3f8971/stm32-periph-wasm/$input" > "$manifest/$input"
done
cargo fetch --manifest-path "$manifest/Cargo.toml" --target wasm32-unknown-unknown --locked
python3 kernel/stm32/machine/build.py
# The nine ESP demos and one F429 bus demo use separate build recipes
# in rebuild-firmware.sh. Do not accept partial engine input checks.
grep -vE '  lab/(prelude-examples|mqtt-thermal|thermal-s3|c3-core/(demo|lamps))/' REBUILD-INPUTS.sha256 |
    sha256sum --check --quiet -
echo '引擎、ROM、SVD、模型和基础 Arm 固件均符合发布清单。请另行检查示例固件。'
