#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
src="$PWD/experiments/c51"
out="$PWD/lab/c51-research"
mkdir -p "$out"
cd "$out"
if [[ -z ${CC:-} ]] && ! command -v clang >/dev/null && [[ -x compiler/usr/bin/clang-18 ]]; then
    export PATH="$out/compiler/usr/bin:$out/compiler/usr/lib/llvm-18/bin:$PATH"
    export LD_LIBRARY_PATH="$out/compiler/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
rev=5dc681275151c4a5d7b85ec9ff4ceb1b25abd5a8
if [[ ! -f emu.tgz ]]; then
    curl -fsSL "https://codeload.github.com/jarikomppa/emu8051/tar.gz/$rev" -o emu.tgz.part
    mv emu.tgz.part emu.tgz
fi
echo '9302ad27c4895e696b73cb9d9ccdaf5a00e180caa97b88e5d1d529b4113cfa64  emu.tgz' | sha256sum -c -
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
tar -xzf emu.tgz --strip-components=1 -C "$work" "emu8051-$rev"/{LICENSE,core.c,opcodes.c,emu8051.h}
cp "$work/LICENSE" EMU8051-LICENSE
head -n 24 "$work/emu8051.h" > EMU8051-NOTICE
# Declarations only. Unreferenced disassembly code is dropped by wasm-ld.
touch "$work/stdio.h"
printf 'int rand(void);\n' > "$work/stdlib.h"
printf '#include <stddef.h>\nvoid *memset(void *, int, size_t);\nchar *strcpy(char *, const char *);\n' > "$work/string.h"
"${CC:-clang}" --target=wasm32 -Os -ffreestanding -nostdlib -I"$work" \
    -Wl,--no-entry,--export=init,--export=programmed,--export=advance,--export=latches,--export=error_code,--export-memory \
    "$work/core.c" "$work/opcodes.c" "$src/bridge.c" -o "$work/cpu.wasm"
sdcc -mmcs51 --model-small --out-fmt-ihx "$src/button.c" -o "$work/button.ihx"
cp "$work"/{cpu.wasm,button.ihx} .
sha256sum cpu.wasm button.ihx | tee assets.sha256
