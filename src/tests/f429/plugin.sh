#!/usr/bin/env bash
# Build only in a disposable copy. Never install a .eext or open an EDA document.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export COSIM_SIMULIDE_DIR="${COSIM_SIMULIDE_DIR:-$root/lab/sheet}"
export COSIM_SIMULIDE_ENTRY="${COSIM_SIMULIDE_ENTRY:-$root/lab/sheet/gpio77/SimulIDE-1.10.1.ts}"
export COSIM_SIMULIDE_ROLLBACK="${COSIM_SIMULIDE_ROLLBACK:-$root/lab/sheet/gpio76/simulation-with-simulide_v1.10.1-original.eext}"
export COSIM_TEST_INTEGRATED=1
export COSIM_F429_DIR="$root/lab/stm32-f4"
export COSIM_THERMAL_PAGE="$root/examples/baseline/plugin/thermal.json"
for asset in normal.bin normal.nm one-output.bin one-output.nm corrupt.bin corrupt.nm sensor.bin; do
    if [[ ! -s "$COSIM_F429_DIR/$asset" ]]; then
        echo "缺少 $asset，请先运行 bash examples/f429/build.sh 和 bash examples/f429/sensor/build.sh" >&2
        exit 1
    fi
done
tar --exclude=extension/node_modules --exclude=extension/dist --exclude=extension/build/dist \
    --exclude=extension/tmp -cf - extension core kernel sensor-sdk adapters | tar -xf - -C "$work"
ln -s "$root/lab" "$work/lab"
ln -s "$root/extension/node_modules" "$work/extension/node_modules"
cd "$work/extension"
version=$(node -p "require('./extension.json').version")
npm run typecheck
for COSIM_F429 in 0 1; do
    export COSIM_F429
    npm run build
    node --test --test-isolation=none --test-name-pattern='包内全部|F429 联测构建|F429 全脚|F429 固件面板|F103 虚拟' build/tests/package.test.mjs
done
cd "$root"
export COSIM_EEXT="$work/extension/build/dist/local-simulide-cosim_v$version.eext"
node --test --test-isolation=none tests/lceda/package.test.mjs tests/f429/plugin.mjs
mkdir -p extension/build/dist
cp "$COSIM_EEXT" "extension/build/dist/EDA-Cosim-v$version-F429.eext"
sha256sum "extension/build/dist/EDA-Cosim-v$version-F429.eext"
if [[ "${COSIM_F429_CAPTURE:-}" == 1 ]]; then
    sha256sum "extension/build/dist/EDA-Cosim-v$version-F429.eext" \
        lab/stm32-f4/{normal.bin,plugin-readings.json,plugin-demo.json} > lab/stm32-f4/plugin-readings.sha256
fi
