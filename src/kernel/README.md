# MCU 内核

[源码目录](../README.md) · [芯片支持清单](../../docs/manual/chips.md) · [扩展开发](../../docs/manual/developer.md)

从芯片型号找到执行后端，再核对固件格式和引脚能力。下表的路径相对于本目录。

| 目标 | 登记与运行入口 | 构建与验证 |
| --- | --- | --- |
| ESP32、C5、C6、P4、S31 | [调试目标](ESP/esp.json) · [引擎](ESP/esp.ts) | [调试内核构建](ESP/build-esp.py) |
| ESP32-C3、S3 | [ESP 适配](ESP/index.ts) · [固件装载](ESP/flash-import.ts) | [共享 Rust 内核](ESP/cpu/build.py) · [离线验证](ESP/README.md) |
| STM32 通用 | [型号与封装](stm32/parts.ts) · [登记](stm32/install.ts) · [HEX 与 BIN](stm32/image.ts) | [芯片表](../../docs/manual/stm32.md) |
| STM32F1 | [目标](stm32f1/target.ts) · [硬件 I²C](stm32f1/hal/index.ts) | [HAL](stm32f1/hal/README.md) · [软件 I²C 对照](stm32f1/README.md) |
| STM32F4 | [入口](stm32f4/index.ts) · [片内外设](stm32f4/devices/) | [CPU 构建](stm32f4/cpu/README.md) |
| STM32 整机 | [整机适配](stm32/machine/st.ts) · [目标表](stm32/machine/chips.json) | [重建](stm32/machine/build.py) |
| 其他系列 | [系列装配](families/index.ts) · [ESP](ESP/esp.ts) · [STM32](families/st.ts) | [ESP 构建](ESP/build-esp.py) · [STM32 构建](families/build-stm.py) |

主控通过[端口契约](port.ts)交换引脚驱动和采样。节点电压和支路电流由[电路求解器](../core/solver/)计算。实验模型的接入范围见[独立实验](../experiments/README.md)。

## 上游项目与修改

- [ESP 内核](ESP/README.md)复用 esp32sim，另用 Espressif 的 ROM 和兼容仿真组件。
- [STM32F1-emulator](https://github.com/danish9661/STM32F1-emulator) 提供 F1、F4 等模型的 CPU 和内存实现。Prelude 调整指令执行、时钟及调试观察，保留 [MIT 声明](../../licenses/STM32F1-emulator-MIT.txt)。
- [stm32-emu](https://github.com/danish9661/stm32-emu) 用于整机模型，适配 GPIO 读回、定时器和串口。[pako](https://github.com/nodeca/pako) 负责解压。构建输入及 MIT、ST 引脚数据、SVD、HAL 和 CMSIS 声明见[组件清单](../../licenses/README.md)。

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
4. 新目标至少用[通用契约检查](contract.mjs)跑一个持续轮询的真实固件，核验推进、驱动、输入、隔离与释放，并补齐对应测试中适用的电路反例。缺模型、无观测、未运行或超时不能记为通过。新声明的每种外设要有独立探头、正例和断线或错参反例。
