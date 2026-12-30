#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
work=lab/display
cpu=lab/stm32-f1/hal/stm32f103.wasm
arm=${CROSS_COMPILE:-arm-none-eabi-}
if ! command -v "${arm}gcc" >/dev/null; then
  export PATH="$PWD/lab/stm32-f1/cross/usr/bin:$PATH"
fi
if [[ ! -s "$cpu" ]]; then
  echo '请先按 kernel/stm32f1/hal/README.md 构建 F103 指令核。' >&2
  exit 2
fi
mkdir -p "$work"
out=$(mktemp -d "$work/build.XXXXXX")
trap 'rm -rf "$out"' EXIT
"${arm}gcc" -mcpu=cortex-m3 -mthumb -Os -Wall -Wextra -Werror \
  -ffreestanding -nostdlib -Wl,--build-id=none -Tkernel/stm32f1/hal/flash.ld \
  examples/display/screens.c -o "$out/screens.elf"
"${arm}objcopy" -O binary "$out/screens.elf" "$out/screens.bin"
cp "$cpu" "$out/stm32f103.wasm"
node --input-type=module - "$out" <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = process.argv[2];
const resources = ['screens.bin', 'stm32f103.wasm'].map(id => ({
  id, sha256: createHash('sha256').update(readFileSync(join(out, id))).digest('hex'),
}));
const firmware = [{uid: 'U1', target: 'stm32f103c8', engine: 'stm32f1.hsi8', asset: 'screens.bin'}];
writeFileSync(join(out, 'screens.assets.json'), JSON.stringify({version: 1, firmware, resources}, null, 2) + '\n');
JS
# Parallel test readers should never observe partially written files.
mv "$out/screens.elf" "$out/screens.bin" "$out/stm32f103.wasm" "$out/screens.assets.json" "$work/"
