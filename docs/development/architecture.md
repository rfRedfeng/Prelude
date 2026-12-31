# 三层架构与组件替换

一次实验由电路、固件、输入和判据组成。宿主负责把用户操作变成这些输入。模型负责执行固件和响应信号。测量和判定读取仿真产生的结果。

| 层 | 代码位置 | 边界 |
| --- | --- | --- |
| 宿主与接入 | [嘉立创扩展](../../src/extension/README.md)、[CLI](../../src/cli/)、[Prelude MCP](../../src/tools/cosim-mcp/)、[通信](../../src/adapters/transport/)、[验收](../../src/verification/) | 读取图纸、资源和输入，选择组件，展示或判定结果 |
| 共享仿真核心 | [电路](../../src/core/circuit/)、[组件注册](../../src/core/registry/)、[会话](../../src/core/api/)、[时钟](../../src/core/runtime/)、[测量](../../src/core/measurement/) | 校验实例、装配会话、对齐时刻、推进引脚与网络、采样、停止并释放资源 |
| 可替换组件 | [主控](../../src/kernel/)、[板外器件](../../src/core/devices/)、[电路求解](../../src/core/solver/)、[器件 SDK](../../src/sensor-sdk/) | 实现共享契约。组件不读取编辑器、用户文件或网络凭据 |

```mermaid
flowchart TB
  A[EDA 图页] --> C[共享会话与仿真时钟]
  B[CLI / MCP] --> C
  C <--> D[主控引擎]
  C <--> E[器件模型]
  C <--> F[电路求解器]
  C --> G[采样与协议解码]
  G --> H[仪器窗口 / 验收报告]
```

## 图页、扩展身份与运行时

- [扩展清单](../../src/extension/extension.json)用 `maplen-prelude` 和固定 UUID 登记。普通原理图 `sch` 负责转换，`simulationSchematicSimulIDE` 负责仿真图页菜单。后者是宿主图页类型。图纸保留兼容的符号、模型属性和接点，电路在 Prelude 中求解。
- [器件库](../../src/extension/src/instrument-library.ts)以 Prelude 注册图形与端子，行为由共享模型提供。菜单通过 [index.ts](../../src/extension/src/index.ts) 分发至[图页控制器](../../src/extension/src/controller.ts)，按图页串行处理运行、暂停、恢复与停止。启动前检查接线、当前页面和固件绑定。修改接线时停止原有调试并重新装配。
- [事件路由](../../src/extension/src/engine-router.ts)通过[宿主监听接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_event.addsimulationenginepulleventlistener.html)接收[动态仿真事件](https://prodocs.lceda.cn/cn/api/reference/pro-api.esch_dynamicsimulationenginepulleventtype.html)。主控面板、Prelude 菜单、顶部事件、MCP（`--eda`）和 CLI（`cosim eda`）全部收敛到同一个[图页控制器](../../src/extension/src/controller.ts)和唯一的 `runId` / `runState` 运行时；已移除旧 `Acceptance` 独立双时钟路径。协议契约见[图页控制协议](图页控制协议.md)。
- 本地启停或收到 `SESSION_STATE_QUERY` 时，Prelude 用 [pushData](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_simulationengine.pushdata.html) 通知 `SESSION_STATE`，状态为 `RUNNING`、`PAUSED` 或 `STOPPED`。该接口返回 `void`，无法据此确认顶部界面刷新或其他引擎同步，详见[原生接入证据](../原生接入证据.md)。唯一正式版使用独立 UUID 并默认启用原生 `STREAM_DATA` 灯体/探针/时钟推帧与开关预选（`prepareContacts` / `COMPONENT_UPDATE`）；无宿主网表（本地启停）时，[图页适配](../../src/extension/src/native.ts)绘制非破坏性 `line` 临时指示标记。运行 Prelude 仿真页时请停用原版 SimulIDE 避免双写。
- [固件绑定](../../src/extension/src/firmware-bank.ts)按工程、图框、源页、实例 UID 和硬件配置区分主控。[本机存储](../../src/extension/src/flash-store.ts)使用 `Prelude-Flash-v1`，校验记录身份和完整性。未授权持久化时可在当前会话加载镜像。
- [环境自检](../../src/extension/src/diagnostics.ts)检查宿主 API、清单版本、器件库和包内资源。构建前的 [SHA-256 清单](../../src/REBUILD-INPUTS.sha256)与运行时的 `dist/resources.json` 在不同环节使用。详见[复建步骤](../validation/releases.md)。

## 替换一个组件

可以先运行[可执行的器件和引擎示例](../manual/components.md)，再按以下边界接入。

- **主控引擎**　按 [ProcessorEngine 与 TimedChip](../../src/kernel/port.ts) 实现装载、推进、采样和释放。芯片型号、端子、镜像边界和引擎 ID 分开登记。参考 [STM32 统一装配](../../src/kernel/stm32/install.ts) 与[独立整机引擎](../../src/kernel/stm32/machine/st.ts)。同一型号的物理封装、调试转接和整机后端用独立描述，测试时核对目标、引擎与固件 UID。
- **器件**　参考 [BH1750](../../src/core/devices/bh1750.ts)，按总线实现每实例状态并加入[共享清单](../../src/core/devices/catalogue.ts)。插件负责[图形适配](../../src/extension/src/registry.ts)与[封装匹配](../../src/extension/src/catalogue.ts)。SHT31 和串口有专门的接入路径。用正接、断线、错地址和多实例隔离验证。
- **电路求解器**　实现 [CircuitSolver](../../src/core/solver/solver.ts)。在同一时刻重复驱动时不能提前推进历史。比较已知分压、支路电流、悬空与分段推进结果。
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
