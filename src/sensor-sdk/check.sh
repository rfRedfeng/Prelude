#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node --test --test-isolation=none *.test.mjs
for kind in i2c spi rs485 modbus-rtu 1-wire single-wire custom; do
  node cli.mjs validate - < "examples/$kind.json"
  node cli.mjs run "examples/$kind.json" "examples/$kind.steps.json"
done
node cli.mjs identify examples/i2c.json examples/diagram.json
node cli.mjs plan examples/i2c.json examples/diagram.json >/dev/null
node cli.mjs verify examples/i2c.json examples/diagram.json
if echo '{}' | node cli.mjs validate - >/dev/null; then
  echo "错误定义未被拒绝" >&2
  exit 1
fi
node cli.mjs list examples/button.json
node cli.mjs verify examples/button.json examples/button.diagram.json
node cli.mjs validate examples/esp32c3.binding.json
node cli.mjs validate examples/sht31.binding.json
node cli.mjs validate examples/mqtt-uart.binding.json
