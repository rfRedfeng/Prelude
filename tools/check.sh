#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../src"
python3 tools/version.py
node tools/prelude/targets.mjs
node --test --test-isolation=none tests/parity/{version,unified}.test.mjs tests/baseline/mcp.test.mjs ../tools/accept.test.mjs
node cli/cosim.mjs capabilities >/dev/null
node --test --test-isolation=none tests/{registry,circuit}/*.test.mjs tests/measurement/{decode,protocols}.test.mjs
node --test tests/replay/*.test.mjs
bash sensor-sdk/check.sh
python3 -B -m unittest discover -s tools/eda-cosim-mcp
python3 -B -m unittest discover -s service/sensorsim/tests
