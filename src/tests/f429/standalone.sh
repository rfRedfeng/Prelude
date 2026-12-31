#!/usr/bin/env bash
# Rebuild the classroom kit in a clean directory. No editor, server, lab binaries
# or course materials are inputs. Only the pinned source archive is copied.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if ! command -v arm-none-eabi-gcc >/dev/null; then
    export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
if [[ -z ${RUSTC:-} ]] && ! command -v rustc >/dev/null; then
    for compiler in "$PWD"/lab/c3-core/rustup/toolchains/stable-*/bin/rustc; do
        if [[ -x "$compiler" ]]; then export RUSTC="$compiler"; break; fi
    done
fi
cp --parents -t "$work" \
    lab/stm32-f1/hal/core.tgz \
    core/*/*.ts core/measurement/*.mjs core/measurement/protocols/*.mjs core/circuit/examples/thermal.json \
    cli/*.mjs verification/*.mjs tools/cosim-mcp/*.mjs adapters/transport/*.ts \
    sensor-sdk/*.mjs sensor-sdk/examples/*.binding.json kernel/{port,sdk}.ts kernel/stm32/*.ts kernel/ESP/*.{ts,json} \
    kernel/families/*.{ts,json} kernel/stm32/machine/{*.ts,*.mts,*.mjs,*.json} \
    kernel/stm32f1/{*.ts,hal/*.ts} kernel/stm32f4/{*.ts,devices/*.ts,io/*.ts,cpu/build.py,cpu/cpu.rs} \
    experiments/stm32-families/{flash.ld,course/steps.S,course/functions.c} \
    tests/parity/client.mjs tests/f429/{*.test.mjs,cpu.S,trace.mjs,check.sh}
cp -R --parents examples/f429 "$work"
cd "$work"
bash tests/f429/check.sh
