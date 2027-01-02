#!/usr/bin/env bash
# Build one profile at a time. Nothing here installs an extension or uploads a file.
set -euo pipefail
cd "$(dirname "$0")/.."
export PRELUDE_PROFILE=${1:-marketplace}
case "$PRELUDE_PROFILE" in marketplace|compat|development) ;; *) echo '可选 marketplace / compat / development' >&2; exit 2 ;; esac
version=$(python3 src/tools/version.py)
python3 tools/release.py --source
if [[ "$PRELUDE_PROFILE" == compat ]]; then
    for image in f103cb f411ce classic c6 soc-f407 cube-led p4rev3; do
        if [[ ! -s "src/lab/debug-engines/$image.bin" ]]; then
            echo "兼容测试缺少 $image.bin，请按 src/tools/debug/README.md 另行构建调试用例。" >&2
            exit 1
        fi
    done
fi
python3 src/tools/prelude/prepare.py
python3 examples/prepare.py --verify
export COSIM_F429=1
# Optional local-import debugger fixtures are built by src/examples/f429/build.sh.
# They are never distributed through the extension or its rebuild manifest.
fixtures="$PWD/src/lab/stm32-f4"
unset COSIM_F429_DIR
if [[ -s "$fixtures/normal.bin" && -s "$fixtures/one-output.bin" && -s "$fixtures/normal.nm" ]]; then
    export COSIM_F429_DIR="$fixtures"
else
    echo '未构建本地 F429 调试夹具，略过对应外部固件导入测试。'
fi
export COSIM_PAGE="$PWD/src/examples/baseline/plugin/lamps.json"
export COSIM_THERMAL_PAGE="$PWD/src/examples/baseline/plugin/thermal.json"
export COSIM_EEXT="$PWD/src/extension/build/dist/$PRELUDE_PROFILE/Prelude-$version.eext"
npm --prefix src/extension run typecheck
npm --prefix src/extension run build
python3 tools/release.py --profile "$PRELUDE_PROFILE" --check "$COSIM_EEXT"
node examples/verify.mjs "$COSIM_EEXT"
(
    cd src/extension
    node --expose-gc --test --test-isolation=none build/tests/{analysis,stability,quick-probe,probe-point,probe-markers,circuit-laws,thevenin,law-markers,wire-labels,circuit-analysis,port-limits,pid-serial,lab,instrument,scope-device,mqtt-native,acceptance,display-layout,display-markers,adjustments,example-placement,lab-catalogue,library-search,display-window,pin-guide,package,firmware-persistence}.test.mjs \
        ../tests/circuit/{analysis*,precision,plants,analog,power,inlet,supply}.test.mjs ../tests/sensor-buses/{w25q32,sensor-power}.test.mjs ../tests/lceda/package.test.mjs ../tests/f429/plugin.mjs
)
dest="out/$PRELUDE_PROFILE"
mkdir -p "$dest"
cp "$COSIM_EEXT" "$dest/Prelude-$version.eext"
(cd "$dest"; sha256sum "Prelude-$version.eext" | tee SHA256SUMS)
if [[ "$PRELUDE_PROFILE" == marketplace ]]; then
    # Refresh the schematic/firmware archive whenever its referenced package changes.
    python3 tools/examples-archive.py
fi
