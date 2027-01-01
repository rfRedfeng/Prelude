#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node src/tests/upstream/esp/fixtures.mjs
node --test --test-isolation=none src/tests/upstream/esp/{hardware,buses,gpio,pads,power}.test.mjs
