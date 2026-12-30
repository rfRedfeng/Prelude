# MH-Z19B UART 二氧化碳传感器

板描述将模型的 RX 接到 GPIO4、TX 接到 GPIO5。从 [esp-emu 1.2.0](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0) 示例包的 `co2/` 目录取 `mhz19b.wasm` 和 `uart_mhz19b-esp32c3.bin`，放到本目录。

从项目根目录执行以下命令。

```bash
bash bin/sensorsim check --board examples/co2/board.json
bash bin/sensorsim run \
  --board examples/co2/board.json \
  --firmware examples/co2/uart_mhz19b-esp32c3.bin \
  --chip esp32c3 --timeout 15 --name mhz19b
bash bin/sensorsim report out/mhz19b
```

查看报告中的 `frame.protocol` 和 `uart.baud`。校验和通过且波特率无法判定时，总体结论为 `unknown`。
