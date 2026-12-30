# 三层架构与组件替换

一次实验由电路、固件、输入和判据组成。宿主负责把用户操作变成这些输入。模型负责执行固件和响应信号。测量和判定读取仿真产生的结果。

| 层 | 代码位置 | 边界 |
| --- | --- | --- |
| 宿主与接入 | [嘉立创扩展](../src/extension/README.md)、[CLI](../src/cli/)、[独立 MCP](../src/tools/cosim-mcp/)、[图页 MCP](../src/tools/eda-cosim-mcp/)、[通信](../src/adapters/transport/)、[验收](../src/verification/) | 读取图纸、资源和输入，选择组件，展示或判定结果 |
| 共享仿真核心 | [电路](../src/core/circuit/)、[组件注册](../src/core/registry/)、[会话](../src/core/api/)、[时钟](../src/core/runtime/)、[测量](../src/core/measurement/) | 校验实例、装配会话、对齐时刻、推进引脚与网络、采样、停止并释放资源 |
| 可替换组件 | [主控](../src/kernel/)、[板外器件](../src/core/devices/)、[电路求解](../src/core/solver/)、[器件 SDK](../src/sensor-sdk/) | 实现共享契约。组件不读取编辑器、用户文件或网络凭据 |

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

## 替换一个组件

- **主控引擎**　按 [ProcessorEngine 与 TimedChip](../src/kernel/port.ts) 实现装载、推进、采样和释放。芯片型号、端子、镜像边界和引擎 ID 分开登记。参考 [STM32 统一装配](../src/kernel/stm32-install.ts) 与[独立整机引擎](../src/kernel/machine/st.ts)。同一型号的物理封装、调试转接和整机后端用独立描述，测试时核对目标、引擎与固件 UID。
- **器件**　参考 [BH1750](../src/core/devices/bh1750.ts)，按总线实现每实例状态并加入[共享清单](../src/core/devices/catalogue.ts)。插件负责[图形适配](../src/extension/src/registry.ts)与[封装匹配](../src/extension/src/catalogue.ts)。SHT31 和串口有专门的接入路径。用正接、断线、错地址和多实例隔离验证。
- **电路求解器**　实现 [CircuitSolver](../src/core/solver/solver.ts)。在同一时刻重复驱动时不能提前推进历史。比较已知分压、支路电流、悬空与分段推进结果。
- **解码器**　从[协议目录](../src/core/measurement/protocols/)新增解析逻辑，在[解码入口](../src/core/measurement/decode.mjs)登记。对照固定波形与实际固件采样，保留原始帧。

## 最小装配实验

进入 `src/`，用受信任的宿主代码替换单个装配函数。下面只在当前会话的环境省略 STM32，其他会话使用默认配置。

```js
import { createHost } from './cli/assembly.mjs'
import { capabilities } from './cli/index.mjs'

const host = createHost({}, { stm32: () => ({ errorInterrupts: new Map() }) })
console.log(capabilities(host).devices.filter(d => d.category === 'mcu'))
```

独立装配支持传入 `stm32`、`esp`、`families`、`devices` 和 `solver`。插件在构建时选择后端。图纸和用例只能引用已登记的 ID。参见[可替换性测试](../src/tests/registry/components.test.mjs)与[依赖检查](../src/tests/registry/imports.test.mjs)。
