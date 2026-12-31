# STM32F1 对照实验

[内核目录](../README.md) · [硬件 I²C 与 HAL](hal/README.md)

## 软件 I²C 对照实验

用 [ARM GCC 编译脚本](build.sh)构建[按键灯、温控灯与不支持外设的反例](firmware/lights.c)。使用 [STM32F1-emulator](https://github.com/danish9661/STM32F1-emulator) 的 [3.3.0 发布包](https://www.npmjs.com/package/stm32f1-emu/v/3.3.0)，按 [ST 数据手册](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf)和 [RM0008](https://www.st.com/resource/en/reference_manual/rm0008-stm32f101xx-stm32f102xx-stm32f103xx-and-stm32f107xx-reference-manual-stmicroelectronics.pdf)选定 LQFP48 和 GPIO 寄存器。使用主 Flash BIN、20 KiB SRAM 和 64 KiB Flash，检查栈顶对齐、容量及 Thumb 复位向量。裸 BIN 无法唯一证明芯片型号。

开发机使用 Node 24、Bash、curl、tar、arm-none-eabi-gcc 和 objcopy。本次 GCC 13.2.1。浏览器检查另需安装 extension 的开发依赖、Python Playwright 和 Chromium。以下在仓库的 `src/` 目录执行。

```sh
bash kernel/stm32f1/check.sh
bash kernel/stm32f1/check.sh --browser
extension/node_modules/.bin/tsc -p kernel/tsconfig.json
(cd extension && npm run typecheck)
```

[检查脚本](check.sh)首次获取固定版本 npm 归档，离线时可预置 lab/stm32-f1/core.tgz。校验 SHA-512 后只提取许可、Wasm 和底层绑定。[预处理](prepare.mjs)再核对 SHA-256，按实例封装 wasm-bindgen 的模块全局变量。绑定及二进制生成在忽略目录。未使用上游 emulator.js 的固定 RAM 写入、指令跳过或虚拟外设回填。正式分发应保留生成的 LICENSE.stm32f1 并核对依赖许可。编译器、Node 和 Python 属于开发环境，浏览器运行时不启动服务。

[浏览器检查](browser-check.py)把两份测试固件、Wasm 和现有电路引擎打成一份测试脚本，在离线的空白 Chromium 上执行。没有使用 EDA 客户端。这一步检查本地打包与执行依赖，无法验证 EDA 扩展大小、资源读取或宿主权限。

## F103 软件 I²C 验收结果

[合成器件和网表](fixture.mjs)经过现有 convert、targets.bind、createTimedRuntime、WireEngine 与节点求解器。电流取自 D1 支路，传感器与逻辑分析仪沿用插件实现。[自动验收](acceptance.test.mjs)从原始电压调用插件的分析仪解码器。没有使用用户私有原理图。

| 项目 | 复现条件与结果 |
| --- | --- |
| 按键灯 | PA0 外接 10 kΩ 下拉，触点接 3.3 V。PA5 串 330 Ω 接 LED，松开、按下、松开得到 0、3.514、0 mA。换 1 kΩ 后约 1.250 mA。开关接到别的网络无效 |
| 温控灯 | PB6 接 SCL，PB7 接 SDA，各用 10 kΩ 上拉。软件 I²C 读取 0x44，命令 2C 06，等待时钟拉伸，固件检查两组 CRC 后按 29 °C 阈值控制 PA5。30、28、30 °C 得到约 3.514、0、3.514 mA。30 °C 首次回读 6D B6 8D 73 33 01，末字节由主控 NACK 结束 |
| 负例 | 断开 SDA、传感器改到 0x45、互换两根线，主控侧可见地址 NACK，没有有效新读数，灯灭。串 0 Ω 与开关后可断开、接通、再次断开和恢复。SDA 对地 100 pF 能完成读取，100 nF 在同样 25 ms 功能时间窗口内无有效读数 |
| 引擎切换 | 同一固件与网表按 UID 选用 120 Ω 输出阻抗的包装实现，330 Ω 灯电流降至约 2.83 mA，默认引擎不变。验证可替换接口，尚无第二款独立 ARM 核心的对照 |
| 拒绝条件 | 断供、错引擎、初始栈越界、复位向量错误、重复注册、无效端子、缺资源、版本不兼容应被拒绝。硬件 I²C1 CR1 写测试触发带 PC 的异常 |

### 软件 I²C 对照内核的限制

只验证裸机 GPIO 轮询。固定按每微秒 8 条指令调度，逐指令检查写入。上游指令数不等同于实际周期。电气模型采用现有通用参数，未实测校准。本适配器能拒绝捕获到的未支持写入，不能完整检测未建模读取。未验收硬件 I²C、任意 HAL 固件、复用、PLL、中断、DMA、复位波形或实时速度。

硬件 I²C1 版本另用上游指令核和自己的寄存器模型。两种实现分开注册与验证。正式集成入口只选硬件版本。详见[硬件模型和接口](hal/README.md)。
