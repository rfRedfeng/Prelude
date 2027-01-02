<div align="center">
  <img src="docs/manual/public/prelude.svg" width="92" alt="Prelude 波形标志">
  <h1>Prelude</h1>
  <strong>让原理图，运行起来。</strong>
  <p>给嘉立创 EDA 专业版里的主控加载固件，沿着真实接线看引脚、总线和屏幕如何响应。</p>
  <p>#嘉立创EDA AI生态热身赛</p>
  <a href="LICENSE"><img alt="自有源码 Apache-2.0" src="https://img.shields.io/badge/source-Apache--2.0-136e82"></a>
  <a href="src/README.md"><img alt="Node 24" src="https://img.shields.io/badge/Node.js-24.x-397646"></a>
  <a href=".github/workflows/ci.yml"><img alt="持续集成" src="https://img.shields.io/badge/CI-GitHub_Actions-225db4"></a>
  <a href="https://github.com/rfRedfeng/Prelude/releases/tag/v1.0.0"><img alt="Prelude v1.0.0" src="https://img.shields.io/badge/release-v1.0.0-12886c"></a>
  <p>
    <a href="docs/README.md">教程目录</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#支持哪些芯片">芯片清单</a> ·
    <a href="#编译和加载固件">固件编译</a> ·
    <a href="#看日志和单步调试">调试</a> ·
    <a href="#器件仪器和协议">器件和仪器</a> ·
    <a href="#用-mcp-让-ai-复测电路">MCP</a> ·
    <a href="#如何判断新固件或传感器通过了验收">CI 验收</a> ·
    <a href="#参与开发">参与开发</a>
  </p>
</div>

> **[下载 Prelude v1.0.0](https://github.com/rfRedfeng/Prelude/releases/download/v1.0.0/Prelude-v1.0.0.eext)**　[配套工程与固件](https://github.com/rfRedfeng/Prelude/releases/download/v1.0.0/Prelude-v1.0.0-examples.zip) · [校验文件](https://github.com/rfRedfeng/Prelude/releases/download/v1.0.0/SHA256SUMS) · [全部下载与更新说明](https://github.com/rfRedfeng/Prelude/releases/tag/v1.0.0)
>
> 在嘉立创 EDA 专业版导入这一个扩展，打开单页普通原理图。第一次体验可选 **Prelude → 示例 → LCD/OLED 双屏**，再用 **联算控制条** 开始。无需安装编译器或其他仿真扩展。
>
> [源码构建](src/README.md) · [原理图接入](docs/manual/schematic.md) · [验证范围](docs/validation/验证状态.md) · [贡献指南](CONTRIBUTING.md)

**Prelude 是一款面向嘉立创 EDA 专业版的非官方嵌入式仿真插件。** 在板子打样前，你可以把编译好的 ESP-IDF 或 STM32 HAL 程序装进原理图上的主控，改变传感器输入、拨动开关、测量电流，看程序和电路怎样相互影响。离开编辑器，同一套仿真核心也可以通过命令行和 MCP 重复执行实验。

在[单页普通原理图](docs/manual/schematic.md)上接线，点击 **Prelude → 联算控制条 → 开始**。你能沿实际导线观察电流方向与强弱，看到 LED 随 PWM 改变明暗。只搭[NE555、LDO、Buck、Boost 或运放电路](docs/manual/analog.md)时无需主控和固件。

联算控制条可以分别开启**电压、电流和动画**。想看电流如何分到两条支路，打开「Prelude → 电路分析 → [电路定律与等效](docs/manual/analog.md#电路定律与等效)」，选中一个节点，沿蓝色箭头看流入，沿橙色箭头看流出。还可以选择回路逐项核对压降，或指定一个电阻负载，比较戴维南等效预测和原图读数。

**比较两组参数，看看输出能否更快恢复。** 「Prelude → 测量与报告」可以按需开启快照、瞬态、PWM 和通信测量。建模和 PID 工具集中在「Prelude → 控制与调参」。选中原理图上的网络和支路，给电子负载设一组阶跃，保留基线，对比电压跌落、过冲和恢复时间。F429 示例固件支持手动下发 PID 参数。可导出 HTML、CSV、JSON，在 MCP 或 CLI 复测同一次运行。[测量与报告](docs/manual/analysis.md) · [固件调参](docs/manual/pid-firmware.md) · [温控、电机和 LED 恒流](docs/manual/plants.md) · [自动化验收与交付](docs/manual/analysis-tools.md)

![Prelude 分析面板，独立浏览器显示两次 F429 闭环仿真的离线记录](docs/manual/guide/analysis-pid.png)

**给原图上电，观察负载突变。** 双击原图的电源符号，选「作为电源输出」或只连同名网络。3V3 自动建议 3.3 V，也可改填 6 V。可以单独停用器件或主控固件，保留图纸和接线。用[端口读数](docs/manual/power.md#辨别回馈与芯片倒灌)区分芯片倒灌和电源回馈，超限按位号提醒。接上 AMS1117、LM1117 或 L7805CV，观察压差、损耗和掉电过程。还可让 F429 采集反馈电压、输出 PWM，用电子负载检查降压电路的恢复时间。[看接线图解、采样曲线和自动验收方法](docs/manual/power.md)

例如，固件打出了 `LED=ON`，灯却没亮。程序有没有走到开灯分支？GPIO 真的拉高了吗？电流有没有经过 LED？在 Prelude 里，可以在同一次仿真中分别查这三个问题。

[![在原理图中调整温度，同时观察主控日志与 LED](docs/assets/temperature.gif)](examples/01-Temperature-LED/README.md)

**[01 温控灯](examples/01-Temperature-LED/README.md)**　ESP32-C3 通过 I²C 读取 SHT31。升温经过 29 °C 时灯灭，降温经过 29 °C 时灯亮。改变输入，观察固件如何记住上一刻的状态。

| [02 开关、PWM 与仪器](examples/02-PWM-Instruments/README.md) | [03 LCD 与 OLED 双屏](examples/03-LCD-OLED/README.md) |
| --- | --- |
| ![拨动开关并用示波器和逻辑分析仪测量](docs/assets/instruments.gif) | ![LCD 逐字显示，OLED 上的小猫眨眼](docs/assets/displays.gif) |
| 两只开关控制亮灭。改变程序的定时参数，用示波器验证 PWM 周期是否从 10 ms 变为 20 ms。 | 固件在同一条 I²C 总线上写入两块屏幕。拔掉一块屏的 SDA，观察另一块是否还能刷新。 |

上面三个 ESP32-C3 演示提供 ESP-IDF 固件源码。想试 STM32，可接着做 **[04 三总线与 OLED](docs/manual/buses.md)**。一颗 F429IG 通过 I²C、单线和 SPI 读取光照、气压、温湿度、陀螺仪和外置 Flash，把结果送到同一块屏幕。

四个[配套工程](examples/README.md)都能从空白原理图一键搭建，也能导入 `.epro2`。**固件随插件提供**。动图取自早期版本，独立版的菜单、读数窗口和安装方式请按下文操作。

## 还可以做什么

| 工作场景 | 可以动手做的事 | 看什么结果 |
| --- | --- | --- |
| 原理图评审 | 在单页原理图直接运行，检查封装、供电、上拉和脚号 | 同一段程序在正确接线、断线和错接时的引脚电平、协议应答和支路电流 |
| 固件调试 | 保持电路不变，替换两个版本的 BIN，从复位入口单步执行 | 运行到指定 PC，比较寄存器、主 RAM、串口和固件日志 |
| 驱动开发 | 在同一条总线上挂多个器件，手动改输入或为各项读数设置波动幅度 | 地址、片选、数据帧、校验和显示内容是否与驱动预期一致 |
| 课堂实验 | 给学生一张灯不亮的图，允许测量和改线，保留同一份固件 | 通过一次只改一根线的对照实验解释故障 |
| 物联网联调 | 把仿真 MCU 的 UART 接到串口或 MQTT 连接器 | 对照主控收发、客户端消息与 LED 电流，确认控制指令走完整个回路 |
| 自动化回归 | 用 CLI 或 AI 客户端重复施加按键、温度或脉冲输入 | 在报告里找到首次偏差发生的时刻、期望值与实际值 |

## 上游项目

感谢 [嘉立创扩展 SDK](https://github.com/easyeda/easyeda-api-sdk)、[esp32sim](https://github.com/mikroverk/esp32sim)、[Espressif esp-emulator](https://github.com/espressif/esp-emulator)、[STM32F1-emulator](https://github.com/danish9661/STM32F1-emulator) 和 [stm32-emu](https://github.com/danish9661/stm32-emu)。[内核目录](src/kernel/README.md)说明各后端的用途，[第三方清单](licenses/README.md)列出固定版本、修改及许可。独立扩展使用 Prelude 电路求解器，官方 SimulIDE Wasm 仅用于独立实验。

## 快速开始

从 [GitHub Release](https://github.com/rfRedfeng/Prelude/releases/tag/v1.0.0) 下载 `Prelude-v1.0.0.eext` 和 `SHA256SUMS`，按[安装指南](docs/guides/安装指南.md)核对文件摘要。只想试用内置示例时，安装扩展即可。需要自己构建的开发者可按[源码构建说明](src/README.md)准备工具链和固定资源。

打开[自己的普通原理图](docs/manual/schematic.md)，直接使用顶栏的「Prelude」，无需转换图纸。若安装过早期测试包，按[安装指引](docs/manual/quickstart.md#安装-prelude)核对发布者并停用旧包。

1. 备份工程和旧安装包，在「高级 → 扩展管理器」导入安装包并启用发布者为 Maplen 的 Prelude。**如果提示替换 SimulIDE，请取消安装**。
2. 在当前工程打开一份单页普通原理图。从普通器件库画图，或在「库 → 器件 → Prelude」取电阻、绿光 LED 与交互开关。[按接线图搭第一条回路](docs/manual/schematic.md#从接线到开始联算)。
3. 停机双击电源符号确认是否输出电压。选择「Prelude → 原理图 → 检查原理图」，按提示核对开路器件和引脚映射。含主控时，双击启用的主控[导入固件](docs/manual/firmware.md)。
4. 用「Prelude → 联算控制条」点「开始」。联算期间单击开关控制灯，开电流标注核对支路。用主控时，双击芯片查看引脚和固件日志。

也可从空白单页选择「Prelude → 示例」，由扩展放置器件和接线并绑定程序。早期未发布版图纸上的扩展器件须从当前库重新放置。下方配套工程已使用新版标识。

**控制条**　打开「Prelude → 联算控制条」。开始、暂停、继续、单步采样和停止均作用于当前运行。「动画」控制导线上的流动效果，「电压」和「电流」分别控制原图读数。关闭动画后保留灯光和异常标记。

**交互开关**　从「Prelude → 原理图 → 放置交互开关」选择落点。1、2 同侧相通，3、4 同侧相通。把 1 和 3 串入支路，联算时单击切换通断。

**MCP 和 CLI**　启用[图页访问](docs/manual/headless.md#检查当前图页)后，控制条、主控面板、MCP 和 CLI 共用同一轮运行。用 `runId` 确认目标，改接线前先停止。

### 选择一个实验

在每张新空白页选择一个示例即可。需要研究原图或保存的布局时，也可单独导入工程。首次导入 `.epro2` 后请核对绑定。若没有程序，停机后双击 U1，从同版配套压缩包的 `firmware/` 目录[导入对应镜像](docs/manual/firmware.md#在已有图页恢复示例)，或用 [Prelude MCP](docs/manual/headless.md) 的 `cosim_firmware` 绑定内置程序。

| Prelude → 示例 | 工程文件 | 手动导入的同版 BIN | 对照教程 |
| --- | --- | --- | --- |
| 智能温控灯 | [Prelude-01.epro2](examples/01-Temperature-LED/Prelude-01.epro2) | `thermal.bin` | [读日志、测电流、查错线](docs/manual/quickstart.md) |
| PWM 与虚拟仪器 | [Prelude-02.epro2](examples/02-PWM-Instruments/Prelude-02.epro2) | `pwm-layout-c3.bin` | [同步观察 PWM 和 I²C](docs/manual/pwm.md) |
| LCD/OLED 双屏 | [Prelude-03.epro2](examples/03-LCD-OLED/Prelude-03.epro2) | `cat-typing-c3.bin` | [核对双屏地址与画面](docs/manual/displays.md) |
| 三总线与 OLED | [Prelude-04.epro2](examples/04-Bus-Display/Prelude-04.epro2) | `f429-bus-display.bin` | [联调 F429、传感器与外置 Flash](docs/manual/buses.md) |
| MQTT 温控灯 | 空白页生成 | 菜单自动绑定 AT 固件 | [授权服务并用 MQTTX 控灯](docs/reference/mqtt.md) |

四个工程均可直接打开普通原理图。首次导入工程或换机后，先按[固件恢复步骤](docs/manual/firmware.md#在已有图页恢复示例)确认各主控的镜像。已有接线的图无需再放置示例。

### 为什么两次 29 °C 的灯态不同

在 01 的**同一轮运行**中依次改变温度，每次等到新的 `THERMO` 读数。程序在两个阈值之间保留上一次灯态。

| 输入顺序 | ① 28 °C | ② 29 °C | ③ 30 °C | ④ 29 °C | ⑤ 28 °C |
| --- | --- | --- | --- | --- | --- |
| 预期灯态 | 灭 | 灭 | 亮 | 亮 | 灭 |
| 原因 | 到达关灯阈值 | 保持灭 | 到达开灯阈值 | 保持亮 | 回到关灯阈值 |

**再做一次故障实验。** 停机，保存测试副本。只把 LED 支路从 IO7 移到 IO8，保持固件不变。重新升到 30 °C，查看日志、IO7 电压和灯的支路电流。程序仍然控制 IO7，灯却接在 IO8。把线接回去再试一次。

[安装与回退](docs/guides/安装指南.md) · [从空白页接线](docs/manual/quickstart.md) · [导入示例工程](docs/guides/示例工程手册.md) · [常见问题](docs/guides/常见问题.md)

## 在自己的原理图上运行

**在自己的原理图上运行**　打开「Prelude → 原理图 → 器件与引脚映射」核对网表和端子。双击主控导入程序。开始后在「Prelude → 仪器 → 电压电流表」查看读数。改线后重新启动。

电流标记沿实际导线移动，方向、速度和颜色取决于支路电流。LED 按平均正向电流显示 PWM 明暗，仪器保留瞬时值。没有主控也可搭建 [NE555 定时、LDO 稳压或 N-MOS 低侧开关电路](docs/manual/analog.md)。这些能力已通过离线验证，客户端画布和操作效果待验收。

固件写 GPIO 后，执行引擎把引脚状态交给电路求解器。求解器根据实际接线和负载计算节点电压与支路电流。传感器、显示屏和存储器读取线上的电平并作出响应，主控再从对应引脚读回结果。

```mermaid
flowchart LR
  A[原理图与网表] --> B[登记模型与映射脚号]
  B --> C[电路及器件实例]
  D[编译后的固件] --> E[ESP32 或 STM32 引擎]
  E -->|驱动引脚| C
  C -->|输入电平与总线应答| E
  E --> F[日志与寄存器]
  C --> G[电压、电流、波形和屏幕]
```

### 读取当前原理图

Prelude 将图中的器件和实体引脚匹配到登记的模型，用当前页的 JLCEDA 网表确定电气连接，用导线几何绘制电流。灯光、开关和显示屏使用临时标记。停止会清除这些标记。整图未接好时，可以先双击器件查看引脚。详见[器件绑定与工程迁移](docs/manual/schematic.md)。

### 为什么采用登记制

库符号能说明器件接在哪里。要执行仿真，Prelude 还要知道**每个脚的电气作用、器件如何响应信号、哪一个引擎能执行这份固件**。这三类信息分别登记。

- **器件与封装**　根据商城料号、制造商型号、脚数与脚名匹配模型。例如 C8734 对应 STM32F103C8T6。换成 F103RE 后，PA5 的物理脚号会从 15 变为 21。
- **行为与实例**　两块引脚顺序不同的 SSD1306 模块可以复用同一个显示模型。分别映射 GND、VCC、SCL、SDA 后，每块屏仍有自己的地址、状态与画面。
- **主控与引擎**　同一颗 F103C8 可以使用专用模型运行硬件 I²C1 温控程序，也可以选择整机模型运行软件 I²C 的 CubeMX 示例。引擎决定能访问哪些外设和内存。

遇到没有登记的型号，可以先检查是否有兼容模型并手动绑定。只有图形的器件按开路处理。找不到合适模型时，欢迎[提交器件需求](https://github.com/rfRedfeng/Prelude/issues/new?template=component.yml)。

## 支持哪些芯片

选型时先查完整料号和封装，再查所需外设。**实体封装、调试转接和整机配置存在重叠，数量不能相加当作芯片总数。**

| 系列 | 联算入口 | 已覆盖的代表性实验 |
| --- | --- | --- |
| ESP32-C3、ESP32-S3 | C3-WROOM-02-N4 模组、S3 虚拟转接 | 温控灯、GPIO、I²C0、UART1、SPI2 双向 DMA。S3 可切换观察两个处理器核 |
| ESP32、ESP32-C5、C6、P4、S31 | 六项调试转接，P4 分 v1.0 和 v3.1 | ROM 启动、GPIO、UART0 日志和[硬件 I²C0、UART1、SPI2 双向 DMA](src/tests/upstream/esp/README.md) |
| STM32F103 | 15 款完整封装，另有 STM32F103C8 示例模块 | HAL 温控灯、GPIO、I²C1、SysTick 和部分中断 |
| STM32F407、F429 | 6 款 F407、9 款 F429 完整封装，另有 STM32F429IG 示例模块 | 整数指令、GPIO、部分时钟与定时器、传感器和信号发生器 |
| STM32F1 / F4 通用调试 | 242 个按目标 ID 选择的 GPIO 转接 | 主 SRAM、指令单步与 A/B/C 部分端口。完整 HAL 启动所需的 PLL、DMA 等要单独核对 |
| STM32 整机 | 18 个系列、54 项 `.soc` 配置 | GPIO 和 SysTick 探针。F103C8、F411VE 另有真实 CubeMX 工程验证 |

**在「库 → 器件 → Prelude」可以搜索 370 个条目。** 其中 336 个主控条目分为 31 个完整封装、2 个示例模块、7 个 ESP 虚拟转接、242 个 STM32 GPIO 调试和 54 个 STM32 整机调试。其他 34 个条目包括 5 种传感器、3 种仪器、2 种通信连接器、2 种显示屏、1 种存储器和 21 种基础、模拟电路及电源器件。[按型号、用途和接口检索](docs/manual/measure.md)

**F429 该选哪一个？** 复核实际原理图时搜索 `STM32F429IGT6`，选择「主控 · 完整封装」下的 LQFP176（C54328），按 176 个物理脚逐一核对。复现 [04 三总线与 OLED](docs/manual/buses.md)时选择「主控 · 示例模块」下的 `STM32F429IG`，只引出实验用的 12 个端子。两者都运行 `stm32f429ig` 目标，不能照搬脚号和接线。

<details>
<summary><strong>展开查看全部 30 款 STM32 实体封装及整机系列</strong></summary>

<!-- packages:start -->

| 系列 | 完整型号 |
| --- | --- |
| F103 | STM32F103C8T6、STM32F103CBT6、STM32F103R8T6、STM32F103RBT6、STM32F103RCT6、STM32F103RDT6、STM32F103RET6、STM32F103V8T6、STM32F103VBT6、STM32F103VCT6、STM32F103VDT6、STM32F103VET6、STM32F103ZCT6、STM32F103ZDT6、STM32F103ZET6 |
| F407 | STM32F407IET6、STM32F407IGT6、STM32F407VET6、STM32F407VGT6、STM32F407ZET6、STM32F407ZGT6 |
| F429 | STM32F429IET6、STM32F429IGT6、STM32F429IIT6、STM32F429VET6、STM32F429VGT6、STM32F429VIT6、STM32F429ZET6、STM32F429ZGT6、STM32F429ZIT6 |

<!-- packages:end -->

整机配置涵盖 C0、F0、F1、F2、F3、F4、F7、G0、G4、H5、H7、L0、L4、L5、N6、U0、U5、WB。可在[自动生成的登记表](docs/manual/chips.md)中搜索 `stm32f411ce` 或 `stm32f103c8.soc`，按目标 ID 确定模型。

</details>

[完整目标与引擎 ID](docs/manual/chips.md) · [立创料号、Flash 与 SRAM 容量](docs/manual/stm32.md) · [通用调试引脚表](src/tools/debug/型号清单.md) · [整机验证用例](src/tools/debug/上游整机.md)

## 编译和加载固件

修改固件时才需要编译环境。停机后双击仿真主控，核对位号、目标与封装，再加载生成的镜像。

### ESP-IDF

01、02、03 使用 ESP32-C3。激活 ESP-IDF v5.5.6 后，在仓库根目录任选一条命令。脚本完成编译、镜像合并并打印摘要。

```bash
python3 examples/01-Temperature-LED/firmware/build.py
python3 examples/02-PWM-Instruments/firmware/build.py
python3 examples/03-LCD-OLED/firmware/build.py
```

在各自的 `firmware/build/` 目录中，依次对应 `temperature-led-c3.bin`、`pwm-layout-c3.bin` 和 `cat-typing-c3.bin`。

自己的 C3 / S3 工程用 `idf.py build` 编译后，可按现有产物选择导入方式。

| 手上有什么 | 在主控面板怎么做 |
| --- | --- |
| 完整 `build/` 目录 | 点「选 build 目录」，插件读取 `flasher_args.json` 或 `flash_args` |
| 三个分开的 BIN | 点「选择 .bin」，同时选引导程序、分区表和应用 |
| 从地址 0 开始的合并 BIN | 直接选取镜像，确认目标芯片正确 |
| 只有更新后的应用 | 已有兼容引导程序和分区表时，用「按地址烧录」按构建清单更新应用。首次启动先提供完整镜像 |

其他 ESP 调试转接使用配套的 ROM 和合并 BIN。P4 要区分硅版本。S31 的开关灯实验使用 ESP-IDF v6.1。参见[八项 ESP-IDF 配置与接线](src/tests/upstream/esp/README.md)。

### STM32CubeMX、HAL 和裸机 C

[04 三总线与 OLED](docs/manual/buses.md)使用 STM32F429IG 示例模块和裸机 C 固件。准备 Arm GNU 工具链后，在仓库根目录执行 `bash examples/04-Bus-Display/firmware/build.sh`。停止仿真后可加载 `src/lab/prelude-examples/f429-bus-display.bin`，核对 OLED 各行显示和 BH1750 两个地址的读数。

在 CubeMX 选择目标、时钟和引脚，把启动文件、HAL、外设初始化与应用一起编译链接。裸机程序同样需要匹配目标的向量表和链接脚本。已有 GNU Arm ELF 时，前两条导出命令任选一条，第三条可查看符号地址。

```bash
arm-none-eabi-objcopy -O binary app.elf app.bin
arm-none-eabi-objcopy -O ihex app.elf app.hex
arm-none-eabi-nm -n app.elf
```

把 `app.elf` 换成自己的文件名。停机后双击 STM32 主控，导入 `app.bin` 或 `app.hex`（Intel HEX），保留 ELF 供调试时查函数地址。HEX 仅支持主 Flash，需从目标基址包含向量表，不支持 Boot 偏移。详见[固件导入说明](docs/manual/firmware.md)。F103、F407、F429 实体封装使用 `0x08000000` 主 Flash 布局，检查初始栈顶、Thumb 复位向量和镜像容量。F103 专用模型先用 HSI 8 MHz，F4 教学模型使用软浮点。

**从 C3 温控灯切换到 F103C8** 时，将 SDA、SCL、灯控从 IO5、IO6、IO7 分别改接 PB7、PB6、PA5。重新核对供电、复位和启动脚，加载[HAL 温控程序](src/kernel/stm32f1/hal/README.md)，用同一组温度输入对比灯态。想验证 USART1、DMA1 或 TIM3 的具体例程，可参考[CubeMX 整机实验](src/tests/upstream/cube/README.md)。

### 关掉工程后还要重新烧录吗

- **内置示例**　从菜单放置时会自动绑定。默认关闭「允许外部交互」也可以记住绑定。重开同一工程、图页和主控后，核对重新加载的固件名称。
- **自己的固件**　显示「仅本次会话」时，重开后需要重新导入。要跨次保存，按[允许外部交互图文教程](docs/manual/external-interactions.md)为可信的 Prelude 开启权限，**重新选择固件**，确认「已保存到本机」。停机、保存并重开工程，核对「已恢复本机 Flash」。

程序从复位入口执行，RAM、PC 和波形采集不会续跑。工程文件不包含本机保存的固件镜像。另存为新工程、换机、迁移旧扩展或重建主控后，请先检查绑定。若未恢复，可导入备份的完整镜像，或用 MCP 重新绑定内置程序。

## 看日志和单步调试

双击目标主控，在「固件日志」点「独立窗口」。每颗主控有自己的输出，可以关闭主控面板，保留日志窗口，同时观察电路。C3 / S3 的 ESP_LOG 可按级别、TAG 或内容过滤，普通打印在同页切换到「原始串口」查看。STM32 在「固件日志」直接显示串口输出。停机前按需导出 TXT 或 JSONL。导出包含保留的完整记录，分享前先检查串口与接线信息。

**一次实际的排查过程**　下面是 F103C8 整机模型执行 CubeMX 温控程序时，Prelude MCP 读到的固件输出和电路测量值。

```text
SHT31 ACK T=30.00 C LED=ON  PA5 3.195 V  D1 3.514 mA
SHT31 ACK T=29.00 C LED=ON  PA5 3.195 V  D1 3.514 mA
SHT31 ACK T=28.00 C LED=OFF PA5 0.000 V  D1 0.000 mA
```

| 观察到的现象 | 接下来查什么 |
| --- | --- |
| 没有新日志 | 清掉过滤条件，核对 UART、镜像和仿真时钟。没有打印的程序先看 PC |
| 持续收到 NACK | 用逻辑分析仪核对 SDA、SCL、地址、应答和上拉 |
| `LED=ON` 但引脚没拉高 | 检查 GPIO 配置、复用、实际执行路径和对应的物理脚 |
| 引脚有电压但电流为零 | 检查 LED 极性、限流电阻、回流路径和原理图网络 |

在单颗支持调试的主控图上，可以继续往指令层查。

1. 确认当前图页已停机，选择「调试 → 从复位入口调试」，或在「Prelude → 运行」中启动后暂停。
2. 点「执行一条指令」，对比 PC、SP、寄存器、指令数和引脚。S3 可切换观察核。
3. 参考同一份 ELF 的符号表，在「目标 PC」输入十六进制指令地址，点「运行到此」。命中时停在执行该地址之前，面板每次最多尝试 1000 步。
4. 在可读的主 RAM 范围内查看 16 字节，核对变量或栈内容。退出时使用原入口的停止按钮。

当前支持指令级调试。源码行断点、任意寄存器写入和实板 JTAG 超出当前范围。[完整调试手册](docs/manual/debug.md)

## 器件、仪器和协议

| 类别 | 已有模型或工具 | 可以改变或测量什么 |
| --- | --- | --- |
| 基础电路 | 开关、LED、电阻、电容、简化 NPN | 改变阻值和开关状态，比较节点电压、负载电流与功率 |
| 传感器 | SHT31、DHT11、BH1750、BMP280、L3GD20 | 温湿度、光照、气压和三轴角速度。支持手动输入，也可按项设置上下限和每次波动幅度，再指定变化周期 |
| 显示与存储 | SSD1306 OLED、LCD1602 + PCF8574、W25Q32JV | 观察显示内容、I²C 地址、SPI 片选、页编程和擦除状态 |
| 信号发生器 | 直流、方波、单次脉冲、关闭输出 | 调节幅度、频率、占空比、脉宽和输出阻抗，测试输入边界 |
| 示波器与电表 | 四通道示波器、电压电流表 | 周期、占空比、瞬时压降、支路电流和平均值 |
| 逻辑分析仪 | 四通道采集，电压 CSV、逻辑 VCD 导出 | 解码 I²C、SPI、UART、DHT11、标准 I²S、Modbus RTU、经典 CAN 和 I3C Basic SDR 子集 |
| 通信 | UART-COM、UART-MQTT | 串口文本、AT 指令、字段映射、消息上下行与控制回报 |

**给温控灯接仪器。** 停机后在「Prelude → 仪器」放置示波器和逻辑分析仪，参考地接 GND。把 IO7 接到 SC1 的 CH1，SDA、SCL 分别接 LA1 的 D0、D1。启动并单次采集，选 I²C 七位解码，检查 SHT31 的 `0x44` 应答。多台仪器可以各自接线和采集，用重叠的仿真时间比较结果。

[![逻辑分析仪采集与协议解码](docs/assets/logic-analyzer.png)](docs/manual/measure.md)

解码器读取实际采到的波形。某项协议可以解码时，仍需核对所选 MCU 引擎、引脚和程序能否产生对应的波形。

**接入 MQTT。** 在空白原理图选「Prelude → 示例 → MQTT 温控灯」，自动绑定 AT 固件。主控通过 UART 与连接器通信，连接器连接你指定的 MQTT 服务。用 MQTTX 订阅温度消息，再下发开灯指令，核对固件回报与支路电流。此实验需要配置外部交互和可用服务。01 至 04 的本地读数均可离线观察。04 还可从 PA9 向 MQ1 单向发送[传感器 JSON 数据](docs/manual/buses.md#可选实验-把串口-json-发给-mqttx)，选择「文本透传」后在 MQTTX 订阅。

[传感器和 SPI Flash](docs/manual/sensor-buses.md) · [信号发生器](docs/manual/generator.md) · [仪器接线与解码范围](docs/manual/measure.md) · [MQTT 联调](docs/reference/mqtt.md)

## 不打开 EDA 也能复测

从仓库根目录运行下面的命令。使用 Node.js 24.14 或更新的 24.x。查询型号和运行基础测试无需客户端、固件或本地引擎文件。

```bash
node src/cli/cosim.mjs --version
node src/cli/cosim.mjs capabilities
node --test --test-isolation=none src/tests/registry/*.test.mjs src/tests/circuit/*.test.mjs
```

### 用按键灯做一次回归

按[构建说明](src/README.md)准备 `button.bin` 和 `stm32f103.wasm` 后，进入 `src/` 运行。电路文件描述器件和网络，资源清单指定每颗主控的固件与引擎，用例指定输入和预期观测。

```bash
cd src
node cli/cosim.mjs verify \
  --circuit core/circuit/examples/button.json \
  --assets examples/headless/button.assets.json \
  --case examples/verification/button.case.json
```

正常接线时，40、80、120、160 µs 的 D1 电流依次约为 **0、3.514、1.250、0 mA**，报告返回 `pass`。将 `--circuit` 换成 `examples/verification/button-wrong.json`，其余参数保持不变。查看 `firstDifference`，第一次偏差应在 80 µs，U1 的 PA0 没读到预期高电平。报告会标出相应的 `KEY` 网络。

把 `verify` 接进 CI 时，可用 `--out` 输出报告。`pass` 表示符合用例，`fail` 表示观测与判据不符，`unverified` 表示缺少能力或证据。详见 [CLI 参数](docs/reference/cli/README.md)和[验收报告](docs/reference/verification/README.md)。

## 用 MCP 让 AI 复测电路

**Prelude MCP 只需配置一个连接。** 你可以让 AI 先复测提交的固件，找到第一次不符合预期的读数，再核对嘉立创里指定图页的接线和日志。

| 想做什么 | 让 AI 怎么查 |
| --- | --- |
| 复现一份实验 | 用 `cosim_capabilities` 确认能力，`cosim_validate` 核对资源，`cosim_verify` 运行用例，`cosim_report` 读证据 |
| 查程序为什么没点亮灯 | 用 `cosim_debug_start` 打开调试会话，保留 `sessionId`。单步执行 `cosim_debug_step`，用 `cosim_debug_inspect` 查看寄存器、引脚和电流，结束时 `cosim_debug_stop` |
| 检查当前工程 | 用 `cosim_sessions`、`cosim_status` 确认窗口和原理图页，`cosim_bindings` 查网络，`cosim_preflight` 预检，`cosim_result` 读取结果 |
| 对照图页与固件 | 在空闲图页调用 `cosim_start`，保存 `runId`。用 `cosim_input` 改输入，`cosim_result` 读电流与日志。用 `cosim_pause` 和 `cosim_resume` 暂停、继续，最后用 `cosim_stop` 停止本次运行 |

<details>
<summary><strong>展开查看 Prelude MCP 配置和权限</strong></summary>

使用与安装包同一提交的源码、Node.js 24.14+ 的 24.x 和 Python 3.10+。把路径换成本机实际路径，资源目录放已准备好的引擎和固件。MCP 工具随源码提供，安装插件不会自动配置客户端。

```toml
[mcp_servers.prelude]
command = "node"
args = ["D:/Prelude/src/tools/cosim-mcp/server.mjs", "--eda", "--resources", "D:/Prelude/src/lab/debug-engines"]
```

启用 `--eda` 后，同一连接可发现 34 个工具。用 [`cosim_analysis`](docs/manual/analysis-tools.md) 在当前运行中按需选模块、扫描负载、调参和导出报告。操作图页还需要嘉立创专业版及已启用的插件。放置、接线和应用映射会改图，仅在获准的副本上操作。只复测本地用例时可去掉 `--eda`，无需启动桌面程序。

`cosim_debug_advance` 的 `timeUs` 是目标绝对时刻，`cosim_advance` 的 `us` 是图页本次推进的增量。不要混用会话标识。

</details>

**可以直接交给 AI 的复测任务**

> 先确认当前工程、原理图页和 U1 的固件，保持接线不变。若图页已由 Prelude 启动，只读取状态。否则用 `cosim_start` 启动本图页并记下 `runId`，在同一次运行中，依次把 SHT31 调到 30、29、28 °C。每次等固件输出新读数，记录 LED 支路电流，核对亮、亮、灭。指出第一次不符的时刻和证据，最后停止你创建的会话。

[Prelude MCP 上手步骤](docs/manual/headless.md) · [调试示例](src/tools/debug/README.md) · [图页工具与参数](src/tools/eda-cosim-mcp/README.md)

## 参与开发

Prelude 采用[三层架构](docs/development/architecture.md)。想加一颗传感器、换一个主控引擎，或者把仿真接进自己的工具，可以从不同目录开始。

| 层次 | 职责 | 代码入口 |
| --- | --- | --- |
| 宿主与接入 | 读取图纸、处理交互、装配会话，把结果交给人或工具 | [EDA 扩展](src/extension/README.md) · [CLI 装配器](src/cli/assembly.mjs) · [Prelude MCP](src/tools/cosim-mcp/) |
| 共享仿真核心 | 表达器件和网络、校验绑定、推进时钟、采集信号与验收 | [注册表](src/core/registry/) · [电路](src/core/circuit/) · [运行时](src/core/runtime/) · [测量](src/core/measurement/) · [验收](src/verification/) |
| 可替换组件 | 实现指令执行、引脚响应、板外器件和电路求解 | [主控接口](src/kernel/port.ts) · [器件目录](src/core/devices/catalogue.ts) · [器件 SDK](src/sensor-sdk/) · [求解器接口](src/core/solver/solver.ts) |

从仓库根目录运行 `node docs/manual/examples/sensor.mjs`，观察新增虚拟器件的两个实例如何独立响应。按[组件接入教程](docs/manual/components.md)准备 F103 引擎后，执行 `node docs/manual/examples/engine.mjs src/lab/debug-engines/stm32f103.wasm`，用新的引擎 ID 验证装配与释放。

### 贡献一个新器件

以新增 I²C 传感器为例，先做一个能读回芯片 ID 的最小实验。

1. 查[现有登记](docs/manual/chips.md)和 [Issues](https://github.com/rfRedfeng/Prelude/issues)，提交[组件提案](https://github.com/rfRedfeng/Prelude/issues/new?template=component.yml)。写明完整型号、封装、规格书、地址选择脚、期望读数和验证电路。
2. 在 `src/core/devices/` 实现每个实例独立的状态，按供电、SDA、SCL 和仿真时间响应。把模型加入共享器件目录。真实封装的脚号匹配在[图页适配层](src/extension/src/catalogue.ts)维护。
3. 至少覆盖正确接线、断线或错址、双实例互不干扰。修改主控登记时运行 `node src/tools/prelude/targets.mjs --write` 同步型号清单，STM32 实体封装另用 `node src/tools/prelude/stm32.mjs --write` 更新容量表。
4. 从 `main` 建立功能分支。运行下列检查后提交 PR，关联 Issue，附上复现命令、预期结果、实测范围与未覆盖的外设。

```bash
bash tools/check.sh
npm --prefix src/extension ci --ignore-scripts
npm --prefix src/extension run typecheck
npm --prefix docs/manual ci --ignore-scripts
npm --prefix docs/manual run build
```

基础检查还需要 Bash 和 Python 3.12。构建完整插件需要另行准备固定版本的引擎、ROM 和示例固件，按[资源清单](src/REBUILD-INPUTS.sha256)核对摘要。按[发布流程](docs/validation/releases.md)运行 `bash tools/marketplace.sh`，目标文件为 `out/marketplace/Prelude-v1.0.0.eext`。开发包、测试包与源码归档分开保管。

### 如何判断新固件或传感器通过了验收

在 PR 的 **Checks** 中打开 **Firmware and sensors**。CI 会从源码构建仿真引擎和固件，按登记用例跑正常电路，再逐次断开一根信号线。维护者可以下载 `prelude-acceptance`，在 `report.json` 里核对本次提交的固件、型号和首次偏差。在本地装好 [Arm GCC 和 Rust 等依赖](docs/validation/acceptance.md)后，从仓库根目录运行同一条命令。

```bash
bash tools/accept.sh
```

| 示例 | 正常电路 | 断线后应该发现什么 |
| --- | --- | --- |
| [F103 四灯](src/examples/f103/sensor-buses/acceptance.json) | 16 步检查灯电流与传感器读数 | 断开 LX1 的 SDA 后，250 ms 时 D1 从约 3.51 mA 降至 0 |
| [F429 外部中断](src/examples/f429/generator/acceptance.json) | 5 步检查 PH2 电平和中断计数 | 断开 FG1 的 OUT 后，200 µs 时应有的第一个中断没有发生 |
| [F429 多总线](src/examples/f429/sensor-buses/acceptance.json) | 19 步检查 I²C、单线、SPI 和 Flash | 逐个断开 BH1750、BMP280、DHT11、L3GD20 和 W25Q32JV 的信号线，核对各自的首个异常读数 |

**通过条件**　正常步骤全部命中、每次断线都在预期位置失败、会话已停止、受检查的器件登记没有遗漏。缺固件、缺观测、断线仍通过都会使检查失败。新增固件请附 `acceptance.json` 和构建脚本。只跑已有示例无法证明新固件有效。[怎样登记用例和审核报告](docs/validation/acceptance.md)

**想参加但还不写代码？** 可以[报告故障](https://github.com/rfRedfeng/Prelude/issues/new?template=bug.yml)、[提出实验或教程建议](https://github.com/rfRedfeng/Prelude/issues/new?template=feature.yml)，或给已有用例补上断线、错址和边界输入。请使用脱敏的最小电路，保留软件版本和复现步骤。

[贡献流程](CONTRIBUTING.md) · [组件开发指南](docs/manual/developer.md) · [源码构建](src/README.md) · [版本记录](CHANGELOG.md) · [全部文档](docs/README.md)

## 验证边界与许可

安装前用 `SHA256SUMS` 检查整包。安装后在原理图选「Prelude → 帮助 → 环境自检」，核对安装身份、宿主接口、器件库和资源清单。异常时选择「导出诊断报告」，检查 `Prelude-diagnostics.json`，仅分享脱敏后与问题有关的字段。

[验收记录](docs/validation/验证状态.md)区分自动化测试、模拟宿主和真实客户端。读数以已实现的指令、外设与电气模型为限，实板时序、信号完整性、射频性能和生产可靠性需要另行测量。另见[兼容性与已知问题](docs/manual/compatibility.md)和[发布路线图](docs/manual/roadmap.md)。

**Maplen.**　Prelude 自有源码采用 [Apache-2.0](LICENSE)。v1.0.0 仅注册普通原理图，使用 Prelude 自身控制条。第三方引擎、ROM、Wasm、固件、SDK 与素材各有分发条件。复用和分发前请核对 [NOTICE](NOTICE)、[许可与来源](licenses/README.md)及对应源码要求。
