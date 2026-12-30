#!/usr/bin/env bash
# Offline once the two F103 builds have been prepared. Never fetch or rebuild on a test run.
set -euo pipefail
cd "$(dirname "$0")/../.."
node --test --test-isolation=none tests/baseline/*.test.mjs
node tests/baseline/run.mjs
