# GPIO 按键

板描述将按键模型的 `A` 引脚接到 ESP32-C3 的 GPIO9。从 [esp-emu 1.2.0](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0) 示例包的 `button/` 目录取 `pushbutton.wasm` 和 `gpio_button-esp32c3.bin`，放到本目录。

SensorSim 的报告可以统计 GPIO 活动。需要向模型发送按下和释放动作时，可按 [Espressif 的虚拟器件指南](https://github.com/espressif/esp-emulator/blob/v1.2.0/docs/guides/PARTS.md) 使用模拟器的控制接口，并用 `--cosim-log` 获取交互事件。也可通过 `run --scenario` 将 `press`、`release` 依次发给 `button`，并为每步指定固件输出片段。
