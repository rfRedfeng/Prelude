#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=${1:-lab/stm32-f1/bus-class}
wasm=${F103_WASM:-lab/stm32-f1/hal/stm32f103.wasm}
if [[ -z ${F103_WASM:-} && ! -f "$wasm" && -f "$out/stm32f103.wasm" ]]; then
  wasm="$out/stm32f103.wasm"
fi
if [[ ! -f "$wasm" ]]; then
  printf '找不到 F103 Wasm，请用 F103_WASM 指向已验证的 stm32f103.wasm。\n' >&2
  exit 1
fi
arm=${CROSS_COMPILE:-arm-none-eabi-}
mkdir -p "$out"
"${arm}gcc" -mcpu=cortex-m3 -mthumb -Os -Wall -Wextra -Werror -DPRELUDE_F103=1 \
  -ffreestanding -nostdlib -Wl,--build-id=none,--defsym=stack_top=0x20005000 \
  -Tkernel/stm32f1/firmware/flash.ld examples/f429/sensor-buses/buses.c -o "$out/f103-sensor-buses.elf"
"${arm}objcopy" -O binary "$out/f103-sensor-buses.elf" "$out/f103-sensor-buses.bin"
if [[ ! "$wasm" -ef "$out/stm32f103.wasm" ]]; then
  cp "$wasm" "$out/stm32f103.wasm"
fi
node --input-type=module - "$out" <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = process.argv[2], asset = 'f103-sensor-buses.bin';
const resources = [asset, 'stm32f103.wasm'].map(id => ({
  id, sha256: createHash('sha256').update(readFileSync(join(out, id))).digest('hex'),
}));
writeFileSync(join(out, 'f103-sensor-buses.assets.json'), JSON.stringify({
  version: 1, firmware: [{ uid: 'U1', target: 'stm32f103c8', engine: 'stm32f1.hsi8', asset }], resources,
}, null, 2) + '\n');
JS
