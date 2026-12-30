#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export COSIM_SIMULIDE_DIR="$PWD/lab/sheet"
export COSIM_SIMULIDE_ENTRY="$COSIM_SIMULIDE_DIR/gpio77/SimulIDE-1.10.1.ts"
export COSIM_SIMULIDE_ROLLBACK="$COSIM_SIMULIDE_DIR/gpio76/simulation-with-simulide_v1.10.1-original.eext"
export COSIM_F429=1 COSIM_TEST_INTEGRATED=1
export COSIM_F429_DIR="$PWD/lab/stm32-f4"
export COSIM_PAGE="$PWD/examples/baseline/plugin/lamps.json"
export COSIM_THERMAL_PAGE="$PWD/examples/baseline/plugin/thermal.json"
version=$(python3 tools/version.py)
dist="$PWD/extension/build/dist"
if [[ "${COSIM_DEBUG:-0}" == 1 ]]; then dist="$dist/debug"; fi
export COSIM_EEXT="$dist/local-simulide-cosim_$version.eext"
(cd extension && npm run typecheck && npm run build)
node --test --test-isolation=none tests/lceda/package.test.mjs tests/f429/plugin.mjs
sha256sum "$COSIM_EEXT"
