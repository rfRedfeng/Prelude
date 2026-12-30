# 编译、加载与恢复固件

从「Prelude → 示例」放置电路时会自动绑定程序。导入工程或换用自己的固件时，双击仿真页的主控，先看位号、目标和封装。使用自己的开发环境编译，Prelude 执行生成的机器码。多主控图逐颗绑定，全部就绪后再启动。更换镜像之前先停机。

| 开发方式 | 交给插件的文件 | 先核对 |
| --- | --- | --- |
| ESP-IDF，ESP32-C3 / S3 | `build/` 目录、同时选齐三份 BIN，或从地址 0 开始的合并 BIN | 目标芯片、分区表、应用偏移 |
| ESP-IDF，其他已登记 ESP 调试目标 | 对应芯片与硅版本的合并 BIN | ROM、启动布局和已接出的 GPIO |
| STM32CubeMX + HAL，或裸机 C | 按所选目标链接的主 Flash BIN | 向量表、主 SRAM、时钟和用到的外设 |

[04 三总线与 OLED](buses.md#修改程序与自动验收)采用 STM32F429IG 裸机 C 程序。在仓库根目录执行 `bash examples/04-Bus-Display/firmware/build.sh`，用 `src/lab/prelude-examples/f429-bus-display.bin` 复测。

## ESP-IDF

[温控灯](quickstart.md)、[PWM 与仪器](pwm.md)和[双屏](displays.md)均使用 ESP32-C3。导入工程后可在主控窗口选择「示例固件」，只在修改程序时才需重新编译。激活 ESP-IDF v5.5.6 环境，从仓库根目录任选一个命令。脚本调用 CMake、Ninja 和 esptool，按 `flash_args` 合并并打印 SHA-256 和路径。

```bash
python3 examples/01-Temperature-LED/firmware/build.py
python3 examples/02-PWM-Instruments/firmware/build.py
python3 examples/03-LCD-OLED/firmware/build.py
```

在对应的 `firmware/build/` 查找 `temperature-led-c3.bin`、`pwm-layout-c3.bin` 或 `cat-typing-c3.bin`。以第一例为例，IO5 接 SDA，IO6 接 SCL，IO7 控灯。改用 S3 时需重新编译 S3 程序，并按该程序核对接线。

**已有自己的 C3 或 S3 项目**时，在已配置正确目标的工程目录运行 `idf.py build`。保持生成文件名与目录结构，按以下方式任选一种加载。

1. 点「选 build 目录」。插件按 `flasher_args.json` 或 `flash_args` 找出需要的镜像。
2. 点「选择 .bin」，一次选齐引导程序 `bootloader.bin`、分区表 `partition-table.bin` 和应用 BIN。
3. 选择完整的合并 BIN。初次启动只提供应用会缺少引导程序和分区表。

已保留兼容引导程序与分区表时，可在支持该功能的主控上用「按地址烧录」只更新应用。按照本次构建清单填入偏移，核对文件后选「写入仿真 Flash」。分区布局变更时重新导入完整镜像。

ESP32、C5、C6、P4、S31 的调试转接使用从地址 0 开始、分区表在 `0x8000` 的合并 BIN。开关灯测试中 S31 使用 ESP-IDF v6.1，其余目标用 v5.5.6。P4 v1.0 与 v3.1 的引擎、ROM、固件要配套。详情见[型号表](chips.md)。

## STM32CubeMX、HAL 与裸机

HAL 是固件中编译链接的外设驱动库。用 CubeMX 选定 MCU、时钟和引脚，将生成的初始化代码、启动文件、HAL 与应用一起编译链接。裸机项目同样需要正确的向量表、启动代码与链接脚本。用 GNU Arm 工具链时，可在 ELF 所在目录导出镜像并查看函数地址。

```bash
arm-none-eabi-objcopy -O binary app.elf app.bin
arm-none-eabi-nm -n app.elf
```

将 `app.elf` 换成实际文件名。保留 ELF 供本地查符号，给插件选择 `app.bin`。原始 BIN 没有完整型号信息，选错封装可能也能通过初步检查。

- **F103、F407、F429 实体封装**按 `0x08000000` 布局。首字为 8 字节对齐的主 SRAM 栈顶，第二字为指向镜像内 Thumb 代码的复位向量。按[实体封装表](stm32.md)检查容量。F103 专用模型先用 HSI 8 MHz，F4 教学模型使用软浮点。
- **F103C8 专用模型**可先选内置 HAL 温控例程。I²C1 的 PB6 接 SCL、PB7 接 SDA，PA5 通过 330 Ω 电阻驱动 LED。把温度从 30 °C 降至 29 °C，灯应保持亮，降至 28 °C 熄灭。
- **STM32 整机模型**按具体配置选择链接布局。`stm32f103c8.soc` 的 CubeMX 温控示例用 GPIO 实现软件 I²C，同时有 USART1 和 TIM3 输出。F411VE 另有按键灯验证。通用 GPIO 转接只覆盖外设子集，完整 HAL 初始化可能停在等待时钟或外设就绪的循环中。

## 重开工程后怎样继续

停机时双击主控，先看固件名下方的状态。保存工程和保存仿真 Flash 是两项操作。

- **内置示例**可以保持「允许外部交互」关闭。出现「已记住内置示例」后，重开同一工程、图页和主控会从安装包重新加载程序。核对「已恢复内置示例」和示例名称。
- **自编 BIN** 显示「仅本次会话」时，重开后需要重新导入。希望跨次保存，按[允许外部交互图文指引](external-interactions.md)开启权限，重新选择固件并确认「已保存到本机」。停机、保存并重开工程，检查「已恢复本机 Flash」。

程序从复位入口重新执行，RAM、PC 和波形不会续跑。复制工程、换电脑、重新创建主控或迁移旧测试版后，重新核对图框、主控和目标。同名位号可能对应不同实例。内置实验从「示例固件」再次选择相应项目，自定义固件重新导入完整镜像。核对启动日志后再重复原输入。

下一步打开[固件日志与指令调试](debug.md)，把一条日志与实际引脚电压和支路电流对应起来。
