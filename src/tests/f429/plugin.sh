#!/usr/bin/env bash
# The full package tests include F429. Use the isolated profile for host events.
set -euo pipefail
exec bash "$(dirname "$0")/../../../tools/marketplace.sh" compat
