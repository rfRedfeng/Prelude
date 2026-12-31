# 独立适配实验

这里验证尚未默认装配的处理器模型。实验通过的范围以各自的测试为准。

- [C51](c51/README.md) 验证 8051 按键、GPIO 和 LED 电流。
- [STM32 系列](stm32-families/README.md) 验证 F401RE、C562RE 与跨型号检查。F429 调试固件也复用这里的链接脚本。

ESP32-C3 和 S3 共用的执行内核在 [kernel/ESP](../kernel/ESP/README.md)。ESP 固件源码在[固件工具目录](../tools/prelude/firmware/)，整套电路在[配套工程](../../examples/README.md)，回归在 [tests/esp](../tests/esp/)。
