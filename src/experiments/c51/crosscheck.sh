#!/usr/bin/env bash
# Optional, independent command-line emulator. This only checks firmware logic.
set -euo pipefail
cd "$(dirname "$0")/../../lab/c51-research"
command -v emu8051-cli >/dev/null || { echo '未验证，缺少 emu8051-cli' >&2; exit 2; }
sha256sum --check assets.sha256
emu8051-cli --version
result=$({
    printf 's\n%.0s' {1..680}
    printf 'di 0xA0 1\nwi 0x90 0xFE\n'
    printf 's\n%.0s' {1..12}
    printf 'di 0xA0 1\nwi 0x90 0xFF\n'
    printf 's\n%.0s' {1..12}
    printf 'di 0xA0 1\nq\n'
} | timeout 10 emu8051-cli button.ihx | awk '/^00A0 /{print $2} /^error:/ {exit 1}')
echo "$result"
test "$result" = $'FF\nFE\nFF'
