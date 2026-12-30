#!/usr/bin/env bash
# Run in a separate build checkout with ESP-IDF v5.5.6 activated.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${IDF_PATH:?请先激活 ESP-IDF v5.5.6 环境}"
python3 ../examples/prepare.py --build
bash ../examples/04-Bus-Display/firmware/build.sh
COSIM_UART_DIR="$PWD/lab/mqtt-thermal" bash examples/mqtt-temperature/build.sh
bash tools/prelude/firmware/build.sh
python3 - <<'PY'
from pathlib import Path
from hashlib import sha256
import shutil
manifest = {p: digest for digest, p in (line.split() for line in Path('REBUILD-INPUTS.sha256').read_text().splitlines())}
for path in ('lab/c3-core/demo/environment.bin', 'lab/c3-core/lamps/leds.bin', 'lab/thermal-s3/temperature-led-s3.bin'):
    out = Path(path)
    compiled = Path('lab/firmware-rebuild') / out.name
    if sha256(compiled.read_bytes()).hexdigest() != manifest[path]:
        raise SystemExit(f'固件与预期不符，请检查版本、SDK 和编译选项 {out.name}')
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(compiled, out)
PY
grep -E '  lab/(prelude-examples|mqtt-thermal|thermal-s3|c3-core/(demo|lamps))/' REBUILD-INPUTS.sha256 |
    sha256sum --check --quiet -
echo '九份 ESP 固件和 F429 综合固件均符合发布清单。'
