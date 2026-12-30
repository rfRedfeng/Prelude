# TMP123 SPI 温度传感器

板描述将模型的 `CS`、`SCK`、`SO` 分别接到 ESP32-C3 的 GPIO7、GPIO6、GPIO2。从 [esp-emu 1.2.0](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0) 示例包的 `thermometer/` 目录取 `tmp123.wasm` 和 `spi_tmp123-esp32c3.bin`，放到本目录。

该示例用于运行上游 SPI 固件并采集交互事件。SensorSim 的 SPI 专项检查尚在规划中。模型用法见 [Espressif 的虚拟器件指南](https://github.com/espressif/esp-emulator/blob/v1.2.0/docs/guides/PARTS.md)。
