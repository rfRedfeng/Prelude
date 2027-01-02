# 编译、加载与恢复固件

从「Prelude → 示例」放置电路时会自动绑定程序。导入工程或换用自己的固件时，双击原理图的主控，先看位号、目标和封装。使用自己的开发环境编译，Prelude 执行生成的机器码。多主控图逐颗绑定，全部就绪后再启动。更换镜像之前先停机。

| 开发方式 | 交给插件的文件 | 先核对 |
| --- | --- | --- |
| ESP-IDF，ESP32-C3 / S3 | `build/` 目录、同时选齐三份 BIN，或从地址 0 开始的合并 BIN | 目标芯片、分区表、应用偏移 |
| ESP-IDF，其他已登记 ESP 调试目标 | 对应芯片与硅版本的合并 BIN | ROM、启动布局和已接出的 GPIO |
| STM32CubeMX + HAL，或裸机 C | 按所选目标链接的主 Flash `.bin` 或 Intel HEX `.hex` | 向量表、主 SRAM、时钟和用到的外设 |

[04 三总线与 OLED](buses.md#修改程序与自动验收)采用 STM32F429IG 裸机 C 程序。在仓库根目录执行 `bash examples/04-Bus-Display/firmware/build.sh`，用 `src/lab/prelude-examples/f429-bus-display.bin` 复测。

[F429 数字降压实验](power.md)使用完整封装和外部 ADC 反馈。运行 `bash tools/check-power.sh` 会编译 C 源码，输出可手动导入的 `buck.hex` 和 `buck.bin`。该固件独立于插件内置菜单。

## 在已有图页恢复示例

在空白原理图选择「Prelude → 示例」会自动放置电路并为主控装入匹配的固件。只想体验示例时，直接用这个入口即可。

首次导入 `.epro2`、迁移工程或替换程序后，先停机并核对 U1 的固件名。已有接线的图页无需重新放置器件。

1. 解压和扩展同批次的 `Prelude-examples.zip`。四个工程目录旁边有一个 `firmware/` 目录，内含四份完整 BIN。工程子目录下的同名目录存放开发源码。
2. 双击主控，按下表选择对应的 BIN。ESP32-C3 点「选择 .bin」，STM32 点「导入 .hex / .bin」。已有程序时点「更换固件」。如果用外部工具，也可以通过 [Prelude MCP](headless.md) 调用 `cosim_firmware`，指定当前会话、原理图页、主控位号和下表的 `example` 值，直接切换到包内程序。
3. 回到主控的「引脚」页核对文件名和保存状态。手动选择的 BIN 适用[自选固件的保存规则](external-interactions.md)，即使文件名和包内示例相同也要检查是否只在本次会话有效。

| 工程 | 手动导入的文件 | MCP `example` |
| --- | --- | --- |
| 01 智能温控灯 | `thermal.bin` | `thermal` |
| 02 PWM 与虚拟仪器 | `pwm-layout-c3.bin` | `pwm` |
| 03 LCD/OLED 双屏 | `cat-typing-c3.bin` | `displays` |
| 04 三总线与 OLED | `f429-bus-display.bin` | `buses` |

从源码自行编译 01 时，脚本的输出名为 `temperature-led-c3.bin`，配套压缩包内的对应文件名为 `thermal.bin`。

## ESP-IDF

[温控灯](quickstart.md)、[PWM 与仪器](pwm.md)和[双屏](displays.md)均使用 ESP32-C3。如需修改程序或生成手动导入的镜像，激活 ESP-IDF v5.5.6 环境，从仓库根目录任选一个命令。脚本调用 CMake、Ninja 和 esptool，按 `flash_args` 合并并打印 SHA-256 和路径。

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

HAL 是固件中编译链接的外设驱动库。用 CubeMX 选定 MCU、时钟和引脚，将生成的初始化代码、启动文件、HAL 与应用一起编译链接。裸机项目同样需要正确的向量表、启动代码与链接脚本。已有主 Flash 的 `.bin` 或 Intel HEX `.hex` 时可直接导入。使用 GNU Arm 工具链从 ELF 导出时，前两条命令任选一条，第三条可查看函数地址。

```bash
arm-none-eabi-objcopy -O binary app.elf app.bin
arm-none-eabi-objcopy -O ihex app.elf app.hex
arm-none-eabi-nm -n app.elf
```

将 `app.elf` 换成实际文件名。停机后双击 STM32 主控，点「导入 .hex / .bin」或「更换固件」，选择 `app.bin` 或 `app.hex`，核对原文件名。保留 ELF 供本地查符号。

- **BIN** 从主 Flash 基址连续装载。文件本身不包含完整型号信息，请核对目标和链接脚本。
- **[Intel HEX](https://onlinedocs.microchip.com/oxy/GUID-4DC87671-9D8E-428A-ADFE-98D694F9F089-en-US-7/GUID-DF9E479D-6BA8-49E3-A2A5-997BBA49D34D.html)** 只接受目标主 Flash 内的数据，基址处须包含初始栈顶和复位向量。数据段之间的空洞按 `0xFF` 填充。校验和错误、地址越界或缺少向量表时会拒绝导入。
- **带 Bootloader 的项目** 暂不支持把应用单独放在偏移地址启动。若应用从 `0x08004000` 开始，而目标主 Flash 基址是 `0x08000000`，请为仿真重新链接到基址，导出含向量表的完整镜像。
- **日志** 继续在「固件日志」查看 STM32 的 UART 输出。ESP-IDF 可以在同页切换 ESP_LOG 与原始串口。

### 核对 STM32 模型

- **F103、F407、F429 实体封装**按 `0x08000000` 布局。首字为 8 字节对齐的主 SRAM 栈顶，第二字为指向镜像内 Thumb 代码的复位向量。按[实体封装表](stm32.md)检查容量。F103 专用模型先用 HSI 8 MHz，F4 教学模型使用软浮点。
- **F103C8 专用模型**可先导入 HAL 温控例程的主 Flash 镜像。I²C1 的 PB6 接 SCL、PB7 接 SDA，PA5 通过 330 Ω 电阻驱动 LED。把温度从 30 °C 降至 29 °C，灯应保持亮，降至 28 °C 熄灭。
- **STM32 整机模型**按具体配置选择链接布局。`stm32f103c8.soc` 的 CubeMX 温控示例用 GPIO 实现软件 I²C，同时有 USART1 和 TIM3 输出。F411VE 另有按键灯验证。通用 GPIO 转接只覆盖外设子集，完整 HAL 初始化可能停在等待时钟或外设就绪的循环中。

## 重开工程后怎样继续

停机时双击主控，先看固件名下方的状态。保存工程和保存仿真 Flash 是两项操作。

- **内置示例**可以保持「允许外部交互」关闭。扩展配置记住绑定后，重开同一工程、图页和主控会从安装包重新加载程序。开始前核对固件名。
- **自编固件** 显示「仅本次会话」时，重开后需要重新导入。希望跨次保存，按[允许外部交互图文指引](external-interactions.md)开启权限，重新选择固件并确认「已保存到本机」。停机、保存并重开工程，检查「已恢复本机 Flash」。

程序从复位入口重新执行，RAM、PC 和波形不会续跑。复制工程、换电脑、重新创建主控或迁移旧测试版后，重新核对原理图页、主控和目标。同名位号可能对应不同实例。若未恢复，按[已有图页的恢复方法](#在已有图页恢复示例)重新绑定，或重新导入自定义固件的完整镜像。核对启动日志后再重复原输入。

下一步打开[固件日志与指令调试](debug.md)，把一条日志与实际引脚电压和支路电流对应起来。
