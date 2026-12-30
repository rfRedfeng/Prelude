#!/usr/bin/env bash
# Offline after the pinned CPU archive and build toolchains are prepared.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 kernel/stm32f4/cpu/build.py
bash examples/f429/build.sh
bash examples/f429/io/build.sh
bash examples/f429/devices/build.sh
bash examples/f429/sensor/build.sh
node --test --test-isolation=none tests/f429/*.test.mjs
