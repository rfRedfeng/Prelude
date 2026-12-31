#!/usr/bin/env bash
# Compile separate diagnostic assets. Never replace the baseline or RC Wasm.
set -euo pipefail
cd "$(dirname "$0")/../.."
dest="$PWD/lab/debug-engines"
if [[ -d lab/c3-core/rustup/toolchains && -x lab/c3-core/cargo/bin/cargo ]]; then
    export RUSTUP_HOME="$PWD/lab/c3-core/rustup" CARGO_HOME="$PWD/lab/c3-core/cargo"
    export PATH="$CARGO_HOME/bin:$PATH"
fi
rustc --version
python3 kernel/stm32f1/hal/build-core.py --debug-dir "$dest"
for chip in c3 s3; do
    python3 kernel/esp/cpu/build.py "$chip" --debug-dir "$dest"
done
python3 tools/debug/resources.py
python3 kernel/families/build-stm.py
python3 kernel/families/build-esp.py
node tools/debug/families.mjs
sha256sum "$dest"/*.wasm
