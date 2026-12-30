# MCU 内核开发与验收

2026-12-29 · 接口 v1 · 本地集成插件已注册 STM32F103C8T6 的 [硬件 I²C1 / HAL 内核](stm32f1/hal/README.md)，普通包保持原范围。下文保留较早的 GPIO 软件 I²C 实验和共同开发规范。

## 软件 I²C 对照实验

用 [ARM GCC 编译脚本](stm32f1/build.sh)构建[按键灯、温控灯与不支持外设的反例](stm32f1/firmware/lights.c)。使用 [STM32F1-emulator](https://github.com/danish9661/STM32F1-emulator) 的 [3.3.0 发布包](https://www.npmjs.com/package/stm32f1-emu/v/3.3.0)，按 [ST 数据手册](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf)和 [RM0008](https://www.st.com/resource/en/reference_manual/rm0008-stm32f101xx-stm32f102xx-stm32f103xx-and-stm32f107xx-reference-manual-stmicroelectronics.pdf)选定 LQFP48 和 GPIO 寄存器。使用主 Flash BIN、20 KiB SRAM 和 64 KiB Flash，检查栈顶对齐、容量及 Thumb 复位向量。裸 BIN 无法唯一证明芯片型号。

开发机使用 Node 24、Bash、curl、tar、arm-none-eabi-gcc 和 objcopy。本次 GCC 13.2.1。浏览器检查另需安装 extension 的开发依赖、Python Playwright 和 Chromium。以下在仓库根执行。

```sh
bash kernel/stm32f1/check.sh
bash kernel/stm32f1/check.sh --browser
extension/node_modules/.bin/tsc -p kernel/tsconfig.json
(cd extension && npm run typecheck)
```

[检查脚本](stm32f1/check.sh)首次获取固定版本 npm 归档，离线时可预置 lab/stm32-f1/core.tgz。校验 SHA-512 后只提取许可、Wasm 和底层绑定。[预处理](stm32f1/prepare.mjs)再核对 SHA-256，按实例封装 wasm-bindgen 的模块全局变量。绑定及二进制生成在忽略目录。未使用上游 emulator.js 的固定 RAM 写入、指令跳过或虚拟外设回填。正式分发应保留生成的 LICENSE.stm32f1 并核对依赖许可。编译器、Node 和 Python 属于开发环境，浏览器运行时不启动服务。

[浏览器检查](stm32f1/browser-check.py)把两份测试固件、Wasm 和现有电路引擎打成一份测试脚本，在离线的空白 Chromium 上执行。没有使用 EDA 客户端。这一步检查本地打包与执行依赖，无法验证 EDA 扩展大小、资源读取或宿主权限。

## 新增或替换一个主控

[SDK 入口](sdk.ts)面向构建期受信代码。器件数据和用户图纸不加载可执行脚本。可以参考 [F103 模块](stm32f1/index.ts)、[封装与目标](stm32f1/target.ts)、[引擎适配](stm32f1/engine.ts)分别开发。

| 层 | 提供的内容 | 不能越过的边界 |
| --- | --- | --- |
| device | 原理图器件、封装、型号匹配、物理脚号、唯一角色和可重复显示名 | 脚号与端子 ID 分开。比如物理 42 是 PB6，端子 ID 为 22 |
| target | 端子表、电源与地、架构、格式、镜像检查、默认引擎 ID | 绑定与启动均校验镜像。更换目标重新绑定。启动假设写入 supplyHint 和能力限制 |
| backend | API 版本、引擎、时序等级、能力、限制、可读资源文件名 | 每次 boot 创建独立实例。支持同一目标的引擎用不同 ID，不得修改其他实例 |
| TimedChip | 按绝对时限运行、提交驱动、接收求解输入、可选外设事件、释放 | 只读取引脚和电压。禁止直接从传感器取温度、替固件决定灯状态或修改应用数据 |

下面的调用在应用初始化时执行一次。替代内核可单独注册，在下一次启动时按图上主控 UID 选择。只有默认目标就省略 installBackend 和 engines。已运行实例不热切换。

```ts
import { installProcessor, installBackend, describeEngine } from './sdk.ts';
import { stm32f103 } from './stm32f1/index.ts';
import { createTimedRuntime } from '../extension/src/timed-runtime.ts';

const module = stm32f103(instantiate);
installProcessor(module);
installBackend(module.device.id, alternative);
const info = describeEngine(alternative.engine.id);
const engines = new Map([[board.mcu.uid, alternative.engine.id]]);
const sim = await createTimedRuntime({ ...config, engines });
```

这里的 instantiate 来自预处理产物，alternative 由开发者提供。完整可执行示例见[浏览器入口](stm32f1/browser.mjs)和[按 UID 替换用例](stm32f1/acceptance.test.mjs)。现有 ESP 仍走原注册入口。SDK v1 复用同一套目标与引擎注册表，describeEngine 仅返回通过新 SDK 注册的能力。能力由实现方声明，是否可信由用例决定。

### 调度与电路检查要求

1. 参照[主控端口](port.ts)。开始时计数为零，run(now) 不前进。收到未来截止时间必须前进且不能越界，输出或模式变更必须在下一次采样前返回 event.pads。外设可通过 next 和 update 声明截止点。单核执行错误应当停机并报告，禁止跳过异常指令继续成功。
2. pad 表达推挽、开漏释放、高阻和上下拉。驱动电阻为正。receive 的电平和电压表由宿主复用，需要缓存时复制。固件和外设的下一次读取取决于同一个节点解。电路有独立求解器，禁止在内核内另建同名 LED 或 SHT31。
3. 每实例独立 RAM、引脚及计数，停机释放引用。多主控仍受[同频调度](../extension/src/signals/processors.ts)限制。不同时间精度和频率的组合另验。功能时钟不得用于保证硬实时。
4. 新目标至少用[通用契约检查](contract.mjs)跑一个持续轮询的真实固件，核验推进、驱动、输入、隔离与释放，并补齐下表中适用的电路反例。缺模型、无观测、未运行或超时不能记为通过。新声明的每种外设要有独立探头、正例和断线或错参反例。

## F103 软件 I²C 验收结果

[合成器件和网表](stm32f1/fixture.mjs)经过现有 convert、targets.bind、createTimedRuntime、WireEngine 与节点求解器。电流取自 D1 支路，传感器与逻辑分析仪沿用插件实现。[自动验收](stm32f1/acceptance.test.mjs)从原始电压调用插件的分析仪解码器。没有使用用户私有原理图。

| 项目 | 复现条件与结果 |
| --- | --- |
| 按键灯 | PA0 外接 10 kΩ 下拉，触点接 3.3 V。PA5 串 330 Ω 接 LED，松开、按下、松开得到 0、3.514、0 mA。换 1 kΩ 后约 1.250 mA。开关接到别的网络无效 |
| 温控灯 | PB6 接 SCL，PB7 接 SDA，各用 10 kΩ 上拉。软件 I²C 读取 0x44，命令 2C 06，等待时钟拉伸，固件检查两组 CRC 后按 29 °C 阈值控制 PA5。30、28、30 °C 得到约 3.514、0、3.514 mA。30 °C 首次回读 6D B6 8D 73 33 01，末字节由主控 NACK 结束 |
| 负例 | 断开 SDA、传感器改到 0x45、互换两根线，主控侧可见地址 NACK，没有有效新读数，灯灭。串 0 Ω 与开关后可断开、接通、再次断开和恢复。SDA 对地 100 pF 能完成读取，100 nF 在同样 25 ms 功能时间窗口内无有效读数 |
| 引擎切换 | 同一固件与网表按 UID 选用 120 Ω 输出阻抗的包装实现，330 Ω 灯电流降至约 2.83 mA，默认引擎不变。验证可替换接口，尚无第二款独立 ARM 核心的对照 |
| 拒绝条件 | 断供、错引擎、初始栈越界、复位向量错误、重复注册、无效端子、缺资源、版本不兼容应被拒绝。硬件 I²C1 CR1 写测试触发带 PC 的异常 |

### 软件 I²C 对照内核的限制

只验证裸机 GPIO 轮询。固定按每微秒 8 条指令调度，逐指令检查写入。上游指令数不等同于实际周期。电气模型采用现有通用参数，未实测校准。本适配器能拒绝捕获到的未支持写入，不能完整检测未建模读取。未验收硬件 I²C、任意 HAL 固件、复用、PLL、中断、DMA、复位波形或实时速度。

硬件 I²C1 版本另用上游指令核和自己的寄存器模型。两种实现分开注册与验证。正式集成入口只选硬件版本。详见[硬件模型和接口](stm32f1/hal/README.md)。
