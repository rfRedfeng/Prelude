# Prelude 0.0.1 · 整机仿真与调试开发版

解压 `Prelude-Engines.zip` 后，进入 `Prelude-Engines` 目录。想在嘉立创 EDA 里搭建温控灯，请先看[安装与操作](#在嘉立创-eda-里操作)。想验证自己的固件，先用下列示例核对模型、接线与计时。独立 MCP 和插件共用调试接口，无需在固件内加入调试代码。**开发版和参赛包共用扩展 ID**，试用独立 MCP 时无需安装插件。

[上游整机与 CubeMX、ESP-IDF 示例](上游整机.md)　·　[常规调试型号](型号清单.md)　·　[接入 MCP](#给-ai-客户端接入独立-mcp)

| 选择模型 | 示例参数 | 验证范围 |
| --- | --- | --- |
| STM32 上游整机，18 个系列、54 项配置 | `soc-f407`、`cube-thermal`、`cube-f411ve` | 各配置跑 GPIO 与 SysTick 探针。F103C8 和 F411VE 使用真实 CubeMX 工程，F103C8 还核对 USART1、DMA1、TIM3 和软件 I²C |
| STM32F1、F4 常规模型，共 95 和 149 项 | `f103`、`f429`、`f411ce` | F103C8 和 F429IG 保留专用模型。其余 242 项用各自编译的开关灯程序验证整数指令、主 SRAM 和 GPIO 子集 |
| ESP32-C3、S3 | `c3`、`s3` | 温控灯、I²C、引脚与 CPU 调试。S3 可切换两个核 |
| ESP32、C3、S3、C5、C6、P4、S31 | `c6-gpio`、`p4rev3-gpio` | 七种 SoC、八个配置，包括两种 P4 硅版本。运行 ESP-IDF 工程，核对开关、灯、引脚边沿、UART 和计时 |

同一型号可以有多个引擎。以 STM32F103C8 为例，`f103` 使用原专用模型，`soc-f103c8` 和 `cube-thermal` 使用上游整机。替换固件时请先核对目标、引擎和接线，保留原配置副本。

## 第一次试用建议从 S3 开始

解压开发包，在含有本说明、`tools` 和 `lab` 的目录打开终端。使用 Node.js 24，已测 24.14.0。下列演示只访问包内数据，自动启动和关闭一个本地 MCP 进程，无需 EDA、npm 安装、账号或开发服务器。

```sh
node tools/debug/demo.mjs s3
```

1. 刚复位时两个核的 PC 都为 `0x40000400`。核 0 为 `ready`，核 1 为 `held`，表示启动程序尚未释放它。
2. 核 0 第一步到 `0x40000454`，第二步到 `0x40000457`。这里的奇数地址是有效的。核 1 尚未执行任何指令。
3. 到 10000 µs 时，两个核具有各自的 PC、栈指针 SP 和指令计数。此时再对核 1 单步，观察它的计数增加。整个芯片和电路共用仿真时钟，选核决定查看哪组寄存器和在哪个核检查停点。
4. 温度依次为 30、29、28 ℃ 时，D1 电流约为 3.514、3.514、0 mA。中间没有重启固件。这组读数来自随包温控灯电路和模型。

换掉末尾的参数即可试用其他目标。运行完整的 stdio 自测可使用 `node --test --test-isolation=none tests/debug/*.test.mjs`。

| 参数 | 随包电路 | 可以核对的结果 |
| --- | --- | --- |
| `c3` | ESP32-C3 温控灯 | RV32IMC，复位后首条跳到 `0x40001E90`，观察 X0～X31、机器状态和 GPIO |
| `s3` | ESP32-S3 温控灯 | Xtensa LX7 双核，A0～A15 使用当前寄存器窗口，另有 PS、SAR、GPIO 等 |
| `f103` | STM32F103C8 HAL 温控灯 | Cortex-M3，首步到 `0x08000398`，可看 GPIO、I²C1、SysTick 快照 |
| `f429` | STM32F429IG 课堂程序 | Cortex-M4 教学子集，`0x20000040` 返回 46、0、0、0，执行 SVC 后 IPSR 为 11 |
| `dual` | 同频双 C3 | U9 和 IC8 加载不同固件，单步后两颗主控都前进到同一时刻 |

表中地址只适用于相应的随包镜像。改编程序后需根据对应的 ELF、反汇编或链接映射选停点。ESP 复位先执行 ROM，再经过引导程序。若启动时要走数百万条指令，先按时间推进到感兴趣的区间。

## 换一颗 STM32 观察开关和 LED

在终端运行下列命令，每条命令都会独立复位、加载对应芯片的程序，断开、闭合再断开 SW1。

```sh
node tools/debug/demo.mjs f103cb
node tools/debug/demo.mjs STM32F411CE
node tools/debug/demo.mjs f407vg
```

| 时刻 | SW1 | PA0 输入 | PA5 输出 | D1 电流 |
| ---: | --- | ---: | ---: | ---: |
| 20 µs | 断开 | 0 | 0 | 0 mA |
| 40 µs | 闭合 | 1 | 1 | 约 3.514 mA |
| 60 µs | 断开 | 0 | 0 | 0 mA |

要自己定位故障，先读 `GPIOA.IDR` 的第 0 位，再看 `GPIOA.ODR` 的第 5 位，最后看 `currentsMA.D1`。输入没变就检查 SW1 网络，输出没变就检查 GPIO 时钟、模式和循环，输出已变但电流为零就检查负载与地。

每种型号都有一对 `lab/debug-engines/<参数>.json` 和 `<参数>.assets.json`，分别描述电路和固件资源。源程序在 `kernel/families/stm-probe.c`。下面以 F411CE 为例，使用 GNU Arm Embedded 工具链编译自己的副本。可先将循环中的条件 `IDR & 1` 改为 `!(IDR & 1)`，验证亮灭顺序反转。原始程序写入栈顶下方的标记是型号参数按 36 进制解释的整数，此处可自选。

```sh
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -ffreestanding -Os -nostdlib -DMODEL=123 -Wl,--build-id=none -Wl,--defsym=ram_bytes=131072 -Wl,--defsym=flash_bytes=524288 -T kernel/families/stm-probe.ld kernel/families/stm-probe.c -o my.elf
arm-none-eabi-objcopy -O binary my.elf my.bin
```

F1 改用 `-mcpu=cortex-m3 -DF1`，查表将两项容量从 KiB 换算成字节。使用从 `0x08000000` 开始的主 Flash BIN。加载时检查长度、初始 SP、Thumb 复位向量，裸 BIN 无法唯一识别型号，请核对链接脚本。通用模型只接出选定封装的 A/B/C 端口子集、GPIO 时钟使能与对齐的 32 位寄存器访问。没有完整的 PLL、浮点、DMA、CCM、定时器或中断控制器。遇到未实现的取指或访存时先看报错地址，完整 HAL 程序优先参考专用 F103C8 温控示例。

## 运行 ESP-IDF 开关灯和启动示例

```sh
node tools/debug/demo.mjs c6-gpio
node tools/debug/demo.mjs p4rev3-gpio
```

开关 SW1 接 IO4，IO5 经 330 Ω 驱动绿灯 D1。仿真推进到 55、65、75 ms，先后看到开关断开、闭合、断开，电流为 0、约 3.514、0 mA。检查串口最后两次 `PROBE` 的 `us`，间隔应约为 10000 µs。IO2 只在输入变化时发出短脉冲，单次采样可能错过它。八项测试、固件源码与重编步骤见 `tests/upstream/esp/README.md`。

去掉 `-gpio` 可运行相应目标的常规示例。C3 和 S3 运行温控灯，其余目标运行启动演示。

```sh
node tools/debug/demo.mjs classic
node tools/debug/demo.mjs c5
node tools/debug/demo.mjs c6
node tools/debug/demo.mjs p4
node tools/debug/demo.mjs p4rev3
node tools/debug/demo.mjs s31
```

观察第一步的 PC 和 55000 µs 时的计数、SP 与 `UART0 · Hello world`。此刻 `p4` 的核 1 仍在复位，`p4rev3` 两核都执行过指令。P4 v1.0 和 v3.1 分别使用 `p4` 和 `p4rev3`，ROM、引擎和固件需配套。

上述六个启动配置接出 IO2、IO4、IO5 的软件 GPIO 和 UART0 控制台。使用从地址 0 开始、分区表在 `0x8000` 的合并 BIN，包含引导程序、分区表和应用。单独应用 BIN 无法启动。未接出 I²C、射频和高速外设复用波形。S2、C2、H2、C61 等尚未接入。

## 在嘉立创 EDA 里操作

### 安装与回退

1. 使用独立 Windows 用户配置，保存工程副本并备好原安装包。参考环境为嘉立创 EDA 专业版 4.1.128，扩展清单声明 `^4.1.0`。本地集成版共用扩展 ID `da6f02cde1cd4384abe56140588973b1`，导入会替换同 ID 扩展。
2. 打开「高级 → 扩展管理器 → 导入」，选择 `plugin/Prelude-Engines.eext`，核对「Prelude 0.0.1 · 调试开发版」，启用并重启客户端。打开 SimulIDE 仿真页，从「高级 → 嵌入式仿真」进入。在扩展管理器的「配置」中勾选「显示在顶部菜单」后，可从顶部直接进入。本包的电路 JSON 供独立 MCP 读取，不能作为 EDA 工程导入。
3. 要回退时停止仿真、结束调试，重新导入原安装包并重启。保留工程副本和固件源文件，避免依赖当前机器上的缓存。

### 从空白页搭建温控灯

1. 在工程中新建并打开一张空白 SimulIDE 仿真页。选择「嵌入式仿真 → 示例 → 智能温控灯」。插件直接生成 ESP32-C3、SHT31、LED、电源、限流与上拉电阻并接线。在线工程会同步图纸。
2. 双击主控 U1，选择「示例固件 → 温控灯」。也可以从「嵌入式仿真 → 加载固件」选择 `lab/debug-engines/temperature-led-c3.bin`。有多颗主控时逐颗双击，分别绑定匹配的固件。
3. 点击顶部 ▶ 开始，双击传感器 TH1，依次设置 30、29、28 ℃，每次等待固件读到新温度。保持同一次运行，LED1 应亮、保持亮、熄灭。再次升至 29 ℃ 应保持灭。
4. 需要串口联网时，在另一张空白页选择「嵌入式仿真 → 示例 → MQTT 温控灯」。双击 MQ1 配置并授权已有的 MQTT 服务器，再为主控选择「示例固件 → MQTT · AT」。服务器密码和连接授权停机时清除。普通温控灯无需 MQTT 服务器。

### 仪器、引脚和日志

- **示波器与逻辑分析仪**。停机后选择「嵌入式仿真 → 仪器 → 示波器」或「仪器 → 逻辑分析仪」。仪器随鼠标移动，在仿真页点一下落图，按 Esc 或右键结束放置。也可从底部「库 → 器件 → EDA-Cosim → 仪器仪表」选择。每页每种仪器最多一台，将各自的 GND 接到电路地。示波器 CH1 接 IO7 看灯控电平，逻辑分析仪 D0、D1 分别接 IO5、IO6。在停机状态双击仪器打开面板，使用顶部 ▶ 运行。逻辑分析仪选 250 ms，点击「单次采集」。完成后选「I²C · 7 位」，SDA 选 D0，SCL 选 D1，检查地址 `0x44` 的应答。没有波形时检查参考地、通道接线和固件是否已启动，改线后重新启动。
- **电压电流表**。选择「嵌入式仿真 → 仪器 → 电压电流表」打开读数面板。电流表选 LED1 所在支路，电压表选同一支路的压降或指定两个测点，无需断线串表。测 PWM 平均值时切到「平均」，等待仿真推进 50 ms。
- **引脚与器件**。双击主控，在「引脚」中用「＋ 添加引脚」观察 GPIO，用「＋ 监视器件」按位号对照电流、压降或输入。未映射的引脚没有接到原图网络。
- **固件输出**。在主控面板选择「固件日志 → 独立窗口」可单独查看该主控的数据。C3、S3 的 ESP_LOG 可按级别和 TAG 筛选，普通打印查看「串口」。STM32 和其他 ESP 目标在「固件日志」显示引擎采集到的 UART 文本。没有串口输出的程序请看引脚、内存或寄存器。导出 TXT 或 JSONL 前检查是否含有敏感信息。

### 固件、Flash 与会话

- **停机后更换固件**。双击主控选择「导入固件」。支持目录导入的主控还可选「选 build 目录」，按烧录清单加载。仅当面板显示「按地址烧录」时，才可分别选择镜像和地址，再点击「写入仿真 Flash」。这些操作只作用于仿真主控。
- **需要跨次恢复时**，在扩展管理器为可信的本地扩展开启「允许外部交互」，确认存储目录可写。加载后核对主控面板的「已保存到本机」。保存工程并正常停机，再打开同一工程、图页和主控，确认「已恢复本机 Flash」。该操作恢复固件，程序从复位重新执行，PC、RAM 和波形采集不会续跑。
- **显示「仅本次会话」时**，仍可运行，关闭后需重新加载。Flash 按本机的工程、图页、主控身份及其硬件映射区分。换电脑、复制工程或改变主控后，若找不到匹配项，请重新加载。只有确需删除本机镜像时，才在备份固件后点击主控面板的「清除 Flash」并确认。
- **释放当前图页会话**，先停止仿真，再用「嵌入式仿真 → 图页 → 解除图页绑定」。清除本机 Flash 需另行操作。

### 在主控面板单步调试

图页指令调试适用于单颗支持调试的主控。启动前先加载固件并结束其他验收会话。

1. 双击主控，选择「调试 → 从复位入口调试」，点击「执行一条指令」。也可在正常运行时先按顶部暂停。切换 S3 的「处理器核」只改变观察对象，不推进时间。
2. 在「目标 PC」输入十六进制地址，点击「运行到此」。在执行该地址前停止，每次至多 1000 步，已经命中时不再推进。ARM Thumb 和 C3 需偶数地址。主 RAM 每次读取 16 字节，首地址框提示可读范围起点。
3. 从复位入口启动的会话用「结束调试」退出，顶部启动的仿真用顶部停止。需要同步观察图上仪器时用顶部 ▶ 运行，独立调试会话只用于检查处理器和电路状态。

### 从普通原理图转换与更换主控

先在同一工程准备空白 SimulIDE 页，再回原理图选择「嵌入式仿真 → 更新/转换到仿真」。进入配对页，停机后从「嵌入式仿真 → 图页 → 器件与引脚映射」选择主控并筛选模型。直接从仿真库搭建的图页使用实际端子，需在页上改线。

按信号名将 VDD、NRST 或 EN 接到 3V3，GND 和引出的 EP 接地。补全原图中已接线的引脚，点击「校验并应用」后重新加载对应 BIN。更换主控保留原有外设，开关试验应使用带开关和限流 LED 的电路。下列文件均在 `lab/debug-engines/`。

| 目标与模型 | 映射 | 固件 |
| --- | --- | --- |
| ESP32-S3 温控灯 | 原 C3 的 IO5、IO6、IO7 分别映射到 IO8、IO9、IO38 | `temperature-led-s3.bin` |
| STM32F103C8 专用温控模型 | SDA、SCL、灯控分别使用 PB7、PB6、PA5 | `hal.bin` |
| STM32F103C8 · 上游整机 | PA0 接开关，PA5 驱动灯 | `cube-led.bin` |
| STM32F411CE 通用 GPIO 调试转接 | PA0 接开关，PA5 驱动灯 | `f411ce.bin` |
| ESP32-C6 调试转接 | IO4 接开关，IO5 驱动灯，IO2 输出短脉冲 | `c6-gpio.bin` |

## 给 AI 客户端接入独立 MCP

在客户端中配置本地 stdio 服务。将示例路径改成实际解压目录，确保客户端能启动 Node.js 24。无需开放网络端口。每条连接只持有一个暂停的调试会话。

```toml
[mcp_servers.prelude_debug]
command = "node"
args = ["D:/Prelude-Engines/tools/cosim-mcp/server.mjs", "--resources", "D:/Prelude-Engines/lab/debug-engines"]
```

进入同一 MCP 连接后，读取 `lab/debug-engines/s3.json` 和 `s3.assets.json`，把解析出的两个对象分别作为 `circuit` 和 `assets` 传入 `cosim_debug_start`。资源目录由启动者指定，工具参数只接受资源标识和摘要。返回 `sessionId` 和 `controllers`，从中取实际 UID、核数、PC 对齐要求、RAM 区间及能力。调试接口接受十进制整数地址。可以参考 `tools/debug/demo.mjs` 的完整调用。

| 工具 | 示例参数或操作 |
| --- | --- |
| `cosim_debug_start` | 传电路和清单对象，先核对返回的 `controllers[].debug`。旧内核返回 null 时仅能按时间推进和观测电路 |
| `cosim_debug_inspect` | `{"sessionId":"S","uid":"U1","core":0,"address":1070104576,"length":16}` 读取 S3 内部 RAM，省略地址只读处理器与电路。长度 1～256 字节 |
| `cosim_debug_step` | `{"sessionId":"S","uid":"U1","core":0}`。检查 `progress.executed`。如果是 0，请看是否等待中断或尚未释放 |
| `cosim_debug_run_to` | `{"sessionId":"S","uid":"U1","core":0,"address":1073742935,"maxSteps":16}`。检查 `progress.reached`，默认 1000 步，最多 10000 步 |
| `cosim_debug_advance` | `{"sessionId":"S","timeUs":10000}` 指向绝对仿真时刻，单次最多前进 250000 µs，目标上限 5000000 µs |
| `cosim_debug_input` | `{"sessionId":"S","input":{"uid":"U2","name":"temperature","value":30}}`。推进后再读 `currentsMA.D1` |
| `cosim_debug_stop` | `{"sessionId":"S"}`。结束后旧 ID 失效，断开连接也释放实例 |

把 S 替换为真实会话 ID。检查 `debug.clock` 中的 `ticksPerUs`、`ticks` 和 `timeUs`。只有报告 HCLK 的 STM32 上游整机还返回 `hclkHz`。原有 `cosim_capabilities`、`cosim_validate`、`cosim_verify` 和 `cosim_report` 继续用于预检和可复测验收。调试停点适合定位问题，不自动判定工程是否合格。

## 从 MCP 操作当前 EDA 图页

Python 3.10 以上使用 `python tools/eda-cosim-mcp/server.py --stdio`。客户端可执行文件不在默认目录时设置 `LCEDA_PRO_EXE`。可先用 `python tools/eda-cosim-mcp/server.py --list` 在离线状态核对工具。图页调试依赖装有对应开发包的专业版和官方桥接能力。

1. 依次用 `cosim_sessions`、`cosim_status` 查出 session、frame、主控 uid，确认 `capabilities.pageDebug` 和该主控的 `debug`。核对图页和固件后用 `cosim_start` 启动独立会话。先停止顶部运行和手动调试。
2. 发送 `cosim_page_debug`，参数为 `{"session":"S","frame":"F","uid":"U","op":"inspect","core":0}`。将标识换成实际值。可传 `address` 读取 16 字节。将 op 换成 `step` 单步，或用 `runToPC` 和整数地址在 1000 步内查找停点。
3. `cosim_advance` 的 `us` 是相对增量。用 `cosim_result` 读取独立会话结果，最后 `cosim_stop`。顶部会话、错图框和失效 UID 均不能由调试请求接管。

## 换固件与引擎

- 使用与芯片、启动方式和已支持外设相匹配的固件。C3、S3 的独立 MCP 可直接使用从地址 0 烧录的合并 BIN。F103 与 F429 使用各自主 Flash 镜像。复制一份配置，修改 `firmware[].asset` 和对应的 `resources[].id`、`sha256`，保留目标和引擎匹配。可用 PowerShell 的 `Get-FileHash -Algorithm SHA256`，将摘要转为小写。新固件先结束旧会话再创建实例。
- 调试接口读取引擎现有状态。STM32 整机复用上游 stm32-emu，ESP 使用相应型号的 esp32sim。统一调度器通过引脚与电路交换电平，调试层按 `kernel/port.ts` 的 `ProcessorDebug` 提供只读快照、指令边界、计数和地址规则。没有安全读取能力时不暴露对应操作。调试操作不写处理器内存，不读任意外设地址，不需要在固件中插桩。
- 当前提供指令级仿真，未提供源码级断点、任意寄存器写入、完整外设仿真和实物 JTAG。S3 两核共享内存与仿真时间。引擎功能计时不能当作实物周期或功耗测量。模型未覆盖的固件可能在启动或外设初始化阶段停住。

## 重建

在开发包根目录使用 Bash、Python 3.12、Node.js 24 和 npm。先运行 `(cd extension && npm ci --ignore-scripts --no-audit --no-fund)`，再运行 `COSIM_DEBUG=1 bash tools/prelude/build.sh`。调试扩展单独输出到 `extension/build/dist/debug/`，使用包内核对过摘要的 Wasm。标准构建仍用原内核。

需要重编固件或引擎时，建议在解压副本中操作。开发包保留运行所需的引擎、ROM 和固件，上游源码归档、开发工具链和离线编译缓存需另备。

- **重编示例固件**。CubeMX 工程见 `tests/upstream/cube/README.md`，ESP-IDF 项目见 `tests/upstream/esp/README.md`。两份说明分别列出所用 SDK、编译步骤及回归命令。
- **重编常规引擎**。在完整开发环境执行 `bash tools/debug/build.sh`，重建 C3、S3、F103 及常规调试引擎、242 份 STM32 GPIO 程序和 ESP 启动示例。准备 Rust 1.101.0、wasm32-unknown-unknown 目标、GNU Arm Embedded 工具链、esp-rom-elfs 20260528 目录（可设 `ESP_ROM_DIR`）、`lab/c3-core/core.tar.gz` 和 `lab/stm32-f1/hal/core.tgz`。P4 rev3 启动示例可复用随包文件，或执行 `bash tests/upstream/esp/build.sh p4rev3-hello` 生成。F429 专用模型复用课堂内核。
- **重编 STM32 上游整机**。按 `tests/upstream/alternate/README.md` 准备固定归档 `lab/upstream/alternate/stm32.tgz`，备好 Rust 的离线依赖、wasm32-unknown-unknown 目标与 wasm-bindgen 0.2.126（可设 `WASM_BINDGEN` 指定可执行文件）。在已安装扩展构建依赖的环境运行 `python3 kernel/machine/build.py`。若还需刷新演示清单，先按 ESP-IDF 说明生成八项本地测试数据，再执行 `node tools/debug/machines.mjs`。该命令会更新 `lab/debug-engines/` 中的示例。

独立 MCP 测试使用真实 stdio 进程。离线界面与模拟宿主测试不能替代 Windows 原生客户端验收。本指南的命令行结果不涵盖原生客户端或实物板卡，客户端实测范围以对应版本的验收记录为准。第三方材料与外发限制见 `licenses/README.md`。本开发包仅供本地验证，请勿公开上传。

## 从包内源码复验

使用 Node.js 24、npm、Python 3、Bash，解压后在包根目录执行。首次安装依赖需要可用的 npm 源或完整的本机缓存。此步骤仅用于重建插件，安装现成的 EEXT 无需这些工具。

```bash
sha256sum -c --quiet checksums.sha256
(cd extension && npm ci --ignore-scripts --no-audit --no-fund)
COSIM_DEBUG=1 bash tools/prelude/build.sh
cmp plugin/Prelude-Engines.eext extension/build/dist/debug/*.eext
node tools/debug/demo.mjs cube-thermal
```

模拟宿主测试需要指定图纸和构建类型。在同一个终端里继续执行。

```bash
export COSIM_DEBUG=1 COSIM_TEST_INTEGRATED=1 COSIM_F429=1
export COSIM_SIMULIDE_DIR="$PWD/lab/sheet" COSIM_F429_DIR="$PWD/lab/stm32-f4"
export COSIM_PAGE="$PWD/examples/baseline/plugin/lamps.json"
export COSIM_THERMAL_PAGE="$PWD/examples/baseline/plugin/thermal.json"
export COSIM_EEXT="$PWD/plugin/Prelude-Engines.eext"
(cd extension && node --test --test-isolation=none build/tests/*.test.mjs)
```
