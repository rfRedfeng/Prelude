# 固件来源与运行库

前三个开箱示例使用 ESP-IDF v5.5.6、RISC-V GCC 14.2.0 和 esptool 4.13.0。合并镜像含启动加载器、分区表和应用，按原理图及虚拟主控参数运行。源码、配置、构建入口在各自的 `firmware` 目录。第三例的小猫位图随源码提供，原始数据为 `kitten.h`。第四例用 Arm GNU 13.2.1 构建独立的 Cortex-M4 程序，链接时指定 `-nostdlib`，屏显字形随 `dashboard.h` 提供。

| 用途 | 源码和构建入口 |
| --- | --- |
| 温控灯 | [ESP32-C3 工程](../../examples/01-Temperature-LED/firmware/) |
| PWM 和虚拟仪器 | [ESP32-C3 工程](../../examples/02-PWM-Instruments/firmware/) |
| LCD 和 OLED | [ESP32-C3 工程](../../examples/03-LCD-OLED/firmware/) |
| F429 三总线、OLED 和 MQTT | [固件源文件](../../src/examples/f429/sensor-buses/buses.c) · [编译和链接](../../examples/04-Bus-Display/firmware/build.sh) |
| MQTT 温控与串口 | [AT、映射和文本固件](../../src/examples/mqtt-temperature/build.sh) |
| 附加灯控、温湿度、S3 温控 | [汇编和 ESP-IDF 工程](../../src/tools/prelude/firmware/) |
| F103 与 F429 | [F103](../../src/kernel/stm32f1/hal/build.sh) · [F429](../../src/examples/f429/build.sh) · [传感器](../../src/examples/f429/sensor/build.sh) |

本目录保留 [ESP-IDF 许可](ESP-IDF-LICENSE.txt)、[SDK 和 ROM 版权声明](ESP-IDF-COPYRIGHT.txt)、[FreeRTOS](FreeRTOS-LICENSE.txt)、[Mbed TLS](Mbed-TLS-LICENSE.txt)、[Newlib](Newlib-IDF.txt) 和[工具链 Newlib](Newlib-GCC.txt)。GCC 运行库的[例外条款](GCC-RUNTIME.txt)与 [GPLv3](GPL-3.0.txt) 配套阅读。有关例外的适用条件，见 [GCC Runtime Library Exception](https://www.gnu.org/licenses/gcc-exception-3.1.en.html)。

本版前三例应用的链接映射显示，三个工程都引入了 FreeRTOS、Mbed TLS 的 `libmbedcrypto`、Newlib 和 `libgcc`。在链接器列出的已选归档成员中，未见无线协议栈的预编译库。可在构建后查看各自 `firmware/build/*.map` 开头列出的归档成员复核。

分发新镜像时，留存产生它的 `sdkconfig`、构建版本、启动加载器和应用的链接映射，逐项检查实际拉入镜像的目标文件。保留以上文本不等于所有列出的库都链接进每个镜像。发布包不附带编译器、完整 SDK 或本地原始日志。参见 [ESP-IDF v5.5.6 的组件版权说明](https://github.com/espressif/esp-idf/blob/v5.5.6/docs/en/COPYRIGHT.rst)。
