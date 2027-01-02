# Prelude 示例工程

安装 [Prelude](../docs/manual/quickstart.md) 后即可体验四个配套工程。在空白原理图从「Prelude → 示例」放置下表对应电路，会自动绑定配套程序，无需安装开发工具。需要保留原有布局时可分别导入 `.epro2`，每份都带有原理图及工程库。

**[下载 v1.0.0 配套工程与固件](https://github.com/rfRedfeng/Prelude/releases/download/v1.0.0/Prelude-v1.0.0-examples.zip)**　02 至 04 使用新版 Prelude 器件和仪器标识。请搭配同批安装包和配套工程，旧图处理见[兼容性说明](../docs/manual/compatibility.md#从早期开发版升级)。从零搭电路可看[手绘接线和原理图检查](../docs/manual/schematic.md)。

| 工程文件 | 「Prelude → 示例」菜单项 | 配套压缩包 `firmware/` 中的文件 | 实验步骤 |
| --- | --- | --- | --- |
| [Prelude-01.epro2](01-Temperature-LED/Prelude-01.epro2) | 智能温控灯 | `thermal.bin` | [设置温度，观察回差，排查错接线](01-Temperature-LED/README.md) |
| [Prelude-02.epro2](02-PWM-Instruments/Prelude-02.epro2) | PWM 与虚拟仪器 | `pwm-layout-c3.bin` | [测 PWM 周期和 I²C 应答](02-PWM-Instruments/README.md) |
| [Prelude-03.epro2](03-LCD-OLED/Prelude-03.epro2) | LCD/OLED 双屏 | `cat-typing-c3.bin` | [检查两块屏幕的总线和画面](03-LCD-OLED/README.md) |
| [Prelude-04.epro2](04-Bus-Display/Prelude-04.epro2) | 三总线与 OLED | `f429-bus-display.bin` | [综合读数、SPI Flash 和可选 MQTT 上报](04-Bus-Display/README.md) |

## 启动、保存和重开

1. 在空白单页普通原理图选「Prelude → 示例」，或将下列工程导入为新工程并打开其中的原理图。两种使用方式任选其一。
2. 停机时双击原理图上的 U1，核对固件。首次导入工程后若未绑定，请[导入上表中的完整 BIN 或用 MCP 指定对应程序](../docs/manual/firmware.md#在已有图页恢复示例)。切到「固件日志」。选择「Prelude → 联算控制条 → 开始」。01～03 使用 ESP32-C3，04 使用 STM32F429IG。接线和程序不同，请按工程选固件。
3. 结束时先导出需要的波形或日志，停止后保存工程。重开同一工程和图页，检查 U1 的固件名称和本机 Flash 状态，再从复位开始运行。Flash 不保存上次的程序计数器或波形。
4. 本机 Flash 按工程、原理图页、器件标识及硬件配置区分，镜像不会写入工程包。迁移、换机、从旧扩展升级或本机存储不可用时，按第 2 步恢复绑定。自编译的程序请另存完整镜像，在目标工程重新导入。详见[固件与恢复](../docs/manual/firmware.md)。

## 在同一个工程运行四例

为每个例程单独建一张**只有一页的普通原理图**。每次只在空白图上放置一个例程，保留原有电路时直接打开对应图纸。切页前先停止联算。四张图可以各有一颗叫 U1 的主控，固件按图页分别保存。电压和电流标注开关则是通用设置。

按 01 → 02 → 03 → 04 依次运行并停止。保存后重开，反过来从 04 开始，核对各自的 U1 固件和输出。如果某一页需要重新绑定，只处理该页。扩展设置不可写或工程标识变化时，按上面的恢复步骤重新选择。程序从复位开始，04 的虚拟 W25Q32JV 也从空白状态开始。

## 修改固件

01～03 的 `firmware/` 目录含完整 ESP-IDF 项目。激活 ESP-IDF 5.5.6 环境，在仓库根目录按需运行其中一条命令。

```sh
python examples/01-Temperature-LED/firmware/build.py
python examples/02-PWM-Instruments/firmware/build.py
python examples/03-LCD-OLED/firmware/build.py
```

在对应的 `firmware/build/` 中选用 `temperature-led-c3.bin`、`pwm-layout-c3.bin` 或 `cat-typing-c3.bin`。这些文件已合并引导程序、分区表和应用。停止仿真，双击 U1 选「导入固件」，导入对应合并镜像后再次开始。恢复发布版时导入原始镜像或用 MCP 切回内置程序。

04 使用 Arm GCC 13.2.1 和 objcopy 2.42，[编译说明](04-Bus-Display/README.md#修改编译及验收)给出了构建命令和产物位置。

## 验收发布输入

以下命令面向维护者。用 Python 3.10 或更新版本检查工程结构与版本。重建时使用 ESP-IDF 5.5.6、RISC-V 编译器 `esp-14.2.0_20260121` 及 esptool 4.13.0。若已在其他路径编译，请从干净的源码副本开始，以免沿用旧的 CMake 缓存。

```sh
python examples/prepare.py
python examples/prepare.py --build
bash examples/04-Bus-Display/firmware/build.sh
python examples/prepare.py --verify
```

`--build` 依次编译前三个 C3 项目，核对固件版本和 [SHA-256 清单](../src/REBUILD-INPUTS.sha256)，全部匹配后才写入 `src/lab/prelude-examples/`。`--verify` 核验四份固件及配套工程。修改源码后试验自己的固件时，用前一节的单项构建命令即可。

用 Node.js 24.14 或更新版本，从已构建的扩展包提取引擎、ROM 和四个固件进行自动化回放。将最后一个参数换成安装包的实际位置。

```sh
npm --prefix src/extension ci --ignore-scripts
node examples/verify.mjs Prelude-v1.0.0.eext
```

已有本地构建输入时，可省略包路径，改读 `src/lab/debug-engines/c3.wasm`、`src/lab/c3-core/c3.rom`、`src/lab/stm32-f4/stm32f429.wasm` 和已核验的示例镜像。前三例使用配套的 CircuitIR 参考电路，覆盖程序重载、同位号跨工程隔离、温控灯错线恢复、PWM 与 I²C 采集、LCD 文字及 OLED 两帧逐像素核对。第四例从工程库引脚和接线重建电路，验证多传感器采集、OLED 内容、串口与离线 MQTT 上报。实际 `.epro2` 导入、图页交互和窗口渲染仍需在[客户端验收](../docs/manual/compatibility.md)。
