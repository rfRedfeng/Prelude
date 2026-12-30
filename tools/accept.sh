#!/usr/bin/env bash
# Build into a separate directory so a release build's pinned inputs are untouched.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -f out/acceptance/report.json
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
(
  cd src
  python3 kernel/stm32f1/hal/sources.py --core-only
  python3 kernel/stm32f1/hal/build-core.py --output-dir "$work"
  python3 -B -c 'import sys; from pathlib import Path; from kernel.stm32f4.cpu.build import build; build(Path(sys.argv[1]))' "$work"
)
node tools/accept.mjs --build --resources "$work"
