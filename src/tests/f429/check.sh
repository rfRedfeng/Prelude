#!/usr/bin/env bash
# Offline after the pinned CPU archive and build toolchains are prepared.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 kernel/stm32f4/cpu/build.py
bash examples/f429/build.sh
bash examples/f429/io/build.sh
bash examples/f429/devices/build.sh
bash examples/f429/sensor/build.sh
bash examples/f429/digital-power/build.sh
node examples/f429/digital-power/export.mjs
node --test --test-isolation=none tests/f429/*.test.mjs
