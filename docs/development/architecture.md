# 三层架构与组件替换

一次实验从电路与输入开始。有主控时再装载固件，自动验收时再指定判据。宿主采集用户操作，模型执行固件或响应信号，仪器和验收工具读取同一次求解的结果。

| 层 | 代码位置 | 边界 |
| --- | --- | --- |
| 宿主与接入 | [嘉立创扩展](../../src/extension/README.md)、[CLI](../../src/cli/)、[Prelude MCP](../../src/tools/cosim-mcp/)、[通信](../../src/adapters/transport/)、[验收](../../src/verification/) | 读取图纸、资源和输入，选择组件，展示或判定结果 |
| 共享仿真核心 | [电路](../../src/core/circuit/)、[组件注册](../../src/core/registry/)、[会话](../../src/core/api/)、[时钟](../../src/core/runtime/)、[测量](../../src/core/measurement/) | 校验实例、装配会话、对齐时刻、推进引脚与网络、采样、停止并释放资源 |
| 可替换组件 | [主控](../../src/kernel/)、[板外器件](../../src/core/devices/)、[电路求解](../../src/core/solver/)、[器件 SDK](../../src/sensor-sdk/) | 实现共享契约。组件不读取编辑器、用户文件或网络凭据 |

```mermaid
flowchart TB
  A[普通原理图与控制条] --> P[图页会话与控制队列]
  B[图页 CLI / MCP] --> P
  P --> C[当前图页的仿真时钟]
  I[离线用例与 CI] --> J[独立会话与时钟]
  J --> K[按会话装配运行组件]
  C --> K
  K <--> D[主控引擎]
  K <--> E[器件模型]
  K <--> F[电路求解器]
  C --> G[采样与协议解码]
  G --> H[仪器窗口与分析报告]
  J --> T[断言与断线对照]
```

## 图页、扩展身份与运行时

- [扩展清单](../../src/extension/extension.json)以 `maplen-prelude` 和固定 UUID `2e5226685b954c85b44a0765bcf6c44b` 仅注册普通原理图菜单。由 [LabSession](../../src/extension/src/lab-session.ts) 分发菜单、按钮、图页 MCP 与 CLI 请求，[Controller](../../src/extension/src/controller.ts) 管理当前运行时。图页工具按[控制协议](图页控制协议.md)核对工程、图页和运行编号。离线 CLI 与 CI 用[独立装配](../../src/cli/assembly.mjs)，不控制编辑器里的实验。
- [原理图读入](../../src/extension/src/source-simulation.ts)核对工程、标签、单页范围与器件绑定。实体端子以导出的 JLCEDA 网表为准。制造网表可能省略虚拟器件，此时校验登记身份、脚号、名称和位置，再按实际导线、网络标记及已知端子恢复连接。无法确认的器件会阻止运行。改线后停机重读。
- [SchematicPage](../../src/extension/src/schematic-page.ts)持有当前页、仪表和显示图层。[图上指示](../../src/extension/src/sheet-displays.ts)使用编辑器临时标记，停止后清理。控制条与图页工具共用同一时钟。切换工程时释放旧监听与窗口，长扫描可由当前运行的停止请求中断。参见[稳定性回归](../../src/extension/build/tests/stability.test.mjs)。
- [模拟模型登记](../../src/core/devices/analog-models.ts)声明端子，求解器和原理图使用相同元件分类。[运行时装配](../../src/extension/src/timed-runtime.ts)根据主控和电路选择执行路径。纯电路使用电路时钟，主控联算按固件事件更新驱动并回读电平。测量和分析读取本次求解结果。
- 旧宿主通道回放用作离线历史对照。生产入口不注册该通道。客户端验收见[验证状态](../validation/验证状态.md)。

## 按需启用分析

图页分析菜单通过 Controller 打开[分析面板](../../src/extension/iframe/analysis.html)。面板、图页 CLI 和 MCP 的写操作进入同一个控制队列，使用同一页的 [Workbench](../../src/extension/src/analysis/workbench.ts)。菜单预选模块，工作台按请求初始化。单独使用静态快照时不会持续采集。模块编进同一扩展包，运行时只创建所选观察器。

- [Acquisition](../../src/extension/src/analysis/acquisition.ts) 校验网络、支路、主控与传感器，从运行时已求解样本读取电压电流。时钟只由联算会话推进。扫描先预检全部参数，再通过现有输入和推进接口分档执行。
- [分析核心](../../src/core/analysis/)负责记录、指标、协议统计及报告。新增只读指标可在这里实现，按模块选项建立实例，在仿真时刻更新，昂贵汇总留到读取报告时。测试应覆盖不启用、悬空、同刻修改、截断及重启清理。
- [实验模型](../../src/core/plants/)按实例保存通用一阶、温度、电机或 LED 状态。温度反馈显式绑定且释放时恢复，其他虚拟控制量只作用于当前对象。模型估算电流不计入原图负载。[F429 固件参数](../../src/kernel/stm32f4/devices/pid.ts)经登记和序号确认后更新。读数、目标和输出来自固件与网络各自的观测。
- [PID 串口调参](../manual/pid-device.md)有独立的[窗口](../../src/extension/iframe/pid-device.html)和[串口连接](../../src/extension/iframe/pid-serial.js)。由用户选择端口、预览并确认读写，按请求序号匹配完整应答行。超时或掉线后不自动重发。图页 MCP、CLI 和仿真参数通道均不能写入这个串口。
- 新模块若需要向外暴露参数，同步更新[输入约束](../../src/tools/eda-cosim-mcp/analysis_contract.py)、[协议核验](../../src/tests/parity/analysis.test.mjs)和[模拟宿主测试](../../src/extension/build/tests/analysis.test.mjs)。[操作手册](../manual/analysis-tools.md)列出本地回归和交付流程。

## 替换一个组件

可以先运行[可执行的器件和引擎示例](../manual/components.md)，再按以下边界接入。

- **主控引擎**　按 [ProcessorEngine 与 TimedChip](../../src/kernel/port.ts) 实现装载、推进、采样和释放。芯片型号、端子、镜像边界和引擎 ID 分开登记。参考 [STM32 统一装配](../../src/kernel/stm32/install.ts) 与[独立整机引擎](../../src/kernel/stm32/machine/st.ts)。同一型号的物理封装、调试转接和整机后端用独立描述，测试时核对目标、引擎与固件 UID。
- **器件**　参考 [BH1750](../../src/core/devices/bh1750.ts)，按总线实现每实例状态并加入[共享清单](../../src/core/devices/catalogue.ts)。插件负责[图形适配](../../src/extension/src/registry.ts)与[封装匹配](../../src/extension/src/catalogue.ts)。SHT31 和串口有专门的接入路径。用正接、断线、错地址和多实例隔离验证。
- **电路求解器**　实现 [CircuitSolver](../../src/core/solver/solver.ts)。在同一时刻重复驱动时不能提前推进历史。用[解析解与步长收敛回归](../../src/tests/circuit/precision.test.mjs)核对分压、RC/RL、稳压、运放与 NE555，注明[精度边界](../manual/analog.md)。
- **解码器**　从[协议目录](../../src/core/measurement/protocols/)新增解析逻辑，在[解码入口](../../src/core/measurement/decode.mjs)登记。对照固定波形与实际固件采样，保留原始帧。

## 最小装配实验

进入 `src/`，用受信任的宿主代码替换单个装配函数。下面只在当前会话的环境省略 STM32，其他会话使用默认配置。

```js
import { createHost } from './cli/assembly.mjs'
import { capabilities } from './cli/index.mjs'

const host = createHost({}, { stm32: () => ({ errorInterrupts: new Map() }) })
console.log(capabilities(host).devices.filter(d => d.category === 'mcu'))
```

独立装配支持传入 `stm32`、`esp`、`families`、`devices` 和 `solver`。插件在构建时选择后端。图纸和用例只能引用已登记的 ID。参见[可替换性测试](../../src/tests/registry/components.test.mjs)与[依赖检查](../../src/tests/registry/imports.test.mjs)。
