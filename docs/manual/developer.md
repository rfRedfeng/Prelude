# 架构与开发流程

组件及求解逻辑放在共享代码中。嘉立创的库、窗口、文件和菜单由插件适配。命令行和 Prelude MCP 的本地验收共用独立装配器。当前两种装配器调用同一套底层时钟和求解器，各自负责入口所需的映射和会话生命周期。

[模型登记](chips.md)区分器件型号、实际脚位、固件目标和执行后端。开发前可在仓库根目录运行 `node src/cli/cosim.mjs capabilities` 查看已装配的器件、引擎与实验目标。变更后执行 `node src/tools/prelude/targets.mjs --write` 同步芯片表，STM32 实体封装另用 `node src/tools/prelude/stm32.mjs --write`。从 `src/` 运行 `node --test --test-isolation=none tests/registry/*.test.mjs` 验证共享装配。

## 三层架构

| 层 | 可修改的部分 | 交给下一层的数据 |
| --- | --- | --- |
| 接入与宿主 | 嘉立创 SDK、图页和窗口、CLI、Prelude MCP | 电路、实例绑定、已核准的固件与输入 |
| 共享仿真核心 | 模型登记、网络装配、调度、测量、验收 | 器件实例、引脚驱动和已求解的电平 |
| 可替换组件 | 处理器引擎、器件模型、求解器 | 时间、状态、驱动和可观测数据 |

先运行[两个可执行例程](components.md)，在独立环境登记一颗传感器，再给现有型号加一个可选引擎。装配层决定使用哪个包。电路数据不直接装入可执行模块。

## 电路引擎与图页控制

先按[适用范围](compatibility.md#仿真引擎与适用范围)确定所需分析。官方[电路引擎仓库](https://github.com/easyeda/easyeda-simulation-engine)将电路模块与服务模块分开。另有[官方 SimulIDE 扩展的 Wasm 工程](https://github.com/easyeda/eext-simulation-with-simulide/tree/main/simulide_to_wasm)，可用于研究在扩展内部直接调用电路模块。Prelude 独立包没有携带该上游 Wasm，也不启动外部仿真服务。

- **电路层**　现有引脚级运行路径由 `timed-runtime.ts` 创建 `WireEngine`，经 `signals/solver.ts` 选择 `nodal`。在同一时刻可能发生多次驱动更新，只有时间推进才能提交储能状态。接入替代实现前应验证高阻、冲突、支路方向、暂停和时间精度。
- **实验适配**　`standalone.ts` 将受支持的电阻、开关、LED 与 GPIO 网络装配成电路。`port-engine.ts` 以固定步长同步 ESP32-C3 和 SimulIDE Wasm，回读电压、电流与亮度。这个实验的时间模型与引脚级事件调度不同，不能直接用于保证短脉冲、SPI 或全部 STM32 型号的时序。
- **宿主层**　`engine-router.ts` 处理图页事件，`native.ts` 对应原生通道。替换求解器仍需单独确认谁响应顶部命令、谁向当前页写入结果，以及切换图页后如何释放运行。官方[监听接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_event.addsimulationenginepulleventlistener.html)标为 Beta，[数据推送接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_simulationengine.pushdata.html)未说明多引擎如何竞争同一通道。

分发变更前须核对所用版本的许可、对应源码、构建输入及修改说明。Prelude 自有源码的 Apache-2.0 声明不覆盖第三方内核。

## 主要目录

| 目录 | 职责 |
| --- | --- |
| `core/contracts`、`core/circuit` | 模型契约、电路格式、端子和网络 |
| `core/devices`、`kernel` | 板外驱动、MCU 后端、引脚与片内外设 |
| `core/runtime`、`core/solver` | 仿真时间、端口事件、节点电压与电流 |
| `core/measurement`、`verification` | 原始采样、解码、验收证据 |
| `extension/src`、`extension/iframe` | 图页转换、组件库、连接、仪器窗口 |
| `cli/assembly.mjs`、`tools/cosim-mcp` | 独立装配、资源声明、AI 调用 |

## 组件怎么接入

以新增 I²C 光照传感器为例。

1. 在共享器件包声明型号、引脚、供电、可设输入、响应范围和默认单位。芯片、模块和自绘排座的脚号可以分别登记，复用同一行为模型。
2. 在 `core/devices` 实现独立的每实例状态。驱动从端子读 SDA、SCL 和供电，从仿真时间判断采样何时完成，经同一网络回送数据。可从现有 SHT31 和显示端点的接线方式入手。解析命令和线路应答可以分别做单测。
3. 在 `core/devices/catalogue.ts` 登记通用器件，独立装配与插件共用清单。给合成电路写 CircuitIR、固件清单和至少一组正常用例。读取通过 `uid` 定位，包含输入、原始返回值及固件验收指标。
4. 在插件端补充接线与视图适配。在器件库登记可摆放符号，支持原图区分料号与手工映射。图页回读得到实际端子和网络。窗口只提交输入并显示已求解的结果。
5. 用同一份固件、拓扑和仿真时刻对照两端的读数。断开一根线或改错地址，核对故障证据。验证两颗器件不共享状态。

开发屏幕时由组件解释控制命令、生成帧，插件和无头观察消费同一份帧。开发主动仪器时由调度器推进输出边沿，再由节点求解器计算带载电压和电流。示波器和验收器读同一份采样。

### 用 CI 验证登记

在仓库根目录运行 `bash tools/check.sh` 检查登记和接口，再用 `bash tools/accept.sh` 编译固件并执行正常与断线用例。准备 Node.js 24.14+ 的 24.x、Python 3.12、Arm GNU 工具链、curl 和 Rust 的 `wasm32-unknown-unknown` 目标。首次构建需联网下载固定版本的处理器源码。

参考 `src/examples/f429/sensor-buses/acceptance.json`。新建用例时在同目录提供 `build.sh`、`circuit.json` 与 `check.case.json`。在 PR 检查中打开 `Firmware and sensors`，核对 `prelude-acceptance` 报告中自己的固件绑定、断线后第一次偏差和 `missing` 列表。完整登记规则见仓库 `docs/validation/acceptance.md`。

## 从原图接入商城器件

在 `extension/src/catalogue.ts` 声明商城编号、制造商型号、封装焊盘与已注册模型端子的对应关系。新芯片行为应先注册独立组件。原理图转换器通过 `bindingState` 产生自动匹配或待确认实例，`compileBindings` 把物理脚定位到原始网络。模型不读取商城编号或位号。补充脚序打乱、型号冲突、NC 被接线及同图多实例用例。转到目标页之前先完成源图确认，应用时重读源图。

## 协议解码组件

在 `src/` 准备好 F429 Wasm、Node.js 24 和 Arm GNU 工具链后执行以下命令。测试用 GPIO 激励验证采样及解码。MCU 的专用协议外设和收发器电气模型需分别验证。

```bash
bash examples/f429/protocols/build.sh
node examples/f429/protocols/check.mjs
node --test --test-isolation=none tests/measurement/*.test.mjs
```

- `core/measurement/protocols/` 每个组件声明协议 ID、通道角色、参数及解码函数。`core/measurement/decode.mjs` 装配已注册的组件。
- 解码器读参考地电压采样、结束时刻和本次配置，返回帧时间范围、原始内容、协议状态和各字节或数据字的波形区间。悬空采样由 `null` 表示。DHT11 组件只消费 DATA 波形。
- 插件分析仪根据组件声明生成通道与参数选择，显示同一套波形和结果表。独立工具可用 `Recorder` 采集后调用同一个 `decode(rows, end, options)`。`rows` 从绝对时间（ps）起，后跟各探头的电压（V）。例如 `{ protocol: 'dht11', threshold: 1.65, x: 1 }` 表示 D0 接 DATA。
- 加入协议时，先用已知原始波形核对帧边界、字段和异常，再以可复现的固件及接线，在插件和独立求解各采一份结果。高速协议先核对采样分辨率，差分直采要单独验证 A/B 或 CANH/CANL 到逻辑位的边沿判定。

## 一次改动的验证顺序

从仓库的 `src/` 使用 Node.js 24，按需准备资源。下面两条可复核注册、图页绑定、网络和仪器。

```bash
node --test --test-isolation=none tests/registry/*.test.mjs
(cd extension && node --test --test-isolation=none \
  build/tests/{bindings,native,lab,instrument,multimeter}.test.mjs)
```

源码测试通过后，补真实固件用例和两入口对照。最后核对 EEXT 包里的库、脚本和资源，并在目标桌面客户端检查放置、ERC、启动、暂停、恢复和停止。变更记录说明已验证构建、原始证据、复现命令及未覆盖行为。完整构建条件见仓库 `src/README.md`。未来器件优先级见[开发计划](roadmap.md)。

## STM32 如何登记和装配

型号表和封装脚序承担不同职责。下列路径相对于 `src/`。

1. 在 `kernel/stm32/parts.ts` 为每款实体芯片登记一行，依次给出 T6 型号主体、商城编号、脚数、Flash 和连续主 SRAM 的 KiB 数。用 ST 数据手册核对封装和容量。型号和料号必须唯一。虚拟转接不带商城身份。
2. 在 `kernel/stm32f1/hal/variants.ts` 或 `kernel/stm32f4/variants.ts` 复用或补充**按脚号排列**的封装。检查供电、启动脚、GPIO 和未连接脚。如果某封装的同脚数变体脚序不同，应单独登记脚序。商城中附加的复用功能别名只用于原图核对，放在 `extension/src/catalogue.ts`，不会给求解器增加外设。
3. `kernel/stm32/install.ts` 供插件和独立求解共同调用。引擎通过 `installProcessor` 注册，兼容封装通过 `installProfile` 复用后端。每个实体型号有自己的目标 ID。旧 C8、IG 保留基准引擎和原始资源，其余型号使用相应系列的分容量 Wasm。引擎只接受登记过的目标，实例通过 UID、profile 和 target 绑定。新指令集或寄存器行为需要先实现对应后端。
4. `core/registry/index.ts` 的 `describeProcessor` 为绑定面板和 CLI 提供同一组型号、封装、引擎及容量字段。用 `node tools/prelude/stm32.mjs --write` 从实际装配结果更新[型号表](stm32.md)，去掉 `--write` 可检查漂移。

### 回归步骤

准备已有固定版本的 `lab/stm32-f1/hal/core.tgz`、带 wasm32-unknown-unknown 目标的 Rust、GNU patch、Arm GNU 工具链、Node.js 24 和 unzip。以下命令从 `src/` 运行。生成的文件仅写入本地 lab 和临时目录。完整插件另需在 `src/extension/` 执行 `npm ci`，并按项目构建说明准备其余资源。

```bash
python3 kernel/stm32f1/hal/build-core.py
python3 kernel/stm32f1/hal/build-core.py --variants
python3 kernel/stm32f4/cpu/build.py
python3 kernel/stm32f4/cpu/build.py --variants
node tools/prelude/stm32.mjs
bash tests/stm32/variants.sh
# 另按仓库发行说明生成 Prelude-v1.0.0.eext，再指定实际位置
COSIM_EEXT="/path/to/Prelude-v1.0.0.eext" bash tests/stm32/variants.sh
```

默认重建维持原有基准哈希。分容量构建在临时 Rust 源文件上应用各自的 `density.patch`，新增按容量启动的接口。核对 `REBUILD-INPUTS.sha256` 和扩展构建时的资源校验。最后一项用包内引擎测试所有实体型号的镜像与 SRAM 边界、固件错绑和 GPIO 负载，并用模拟宿主跑三个系列的原图转换。Windows 原生验证需另行记录。
