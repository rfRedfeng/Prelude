# SHT31 I²C 温湿度传感器

板描述将模型接到 ESP32-C3 的 SCL GPIO6、SDA GPIO5，器件地址为 `0x44`。从 [esp-emu 1.2.0](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0) 示例包的 `sensor/` 目录取 `sht31.wasm` 和 `i2c_sensor-esp32c3.bin`，放到本目录。

启动命令和正常接线、错线的对照步骤见[快速开始](../../README.md#快速开始)。模型及 ESP-IDF 示例来自 [Espressif 的虚拟器件指南](https://github.com/espressif/esp-emulator/blob/v1.2.0/docs/guides/PARTS.md)。
