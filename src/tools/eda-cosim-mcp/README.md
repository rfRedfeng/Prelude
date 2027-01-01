# Prelude MCP 图页工具

图页适配器让外部 Agent 通过嘉立创专业版的官方 MCP 调用已安装的 Prelude 插件。需要支持该接口的插件和 Python 3.10+，无需 pip、常驻服务或网络端口。正常在 EDA 内操作插件时无需运行本工具。

`initialize` 返回的 `serverInfo.version` 与同一源码版本的 Prelude 插件同步。该值表示本地适配器的版本，不代表当前客户端已安装的版本。`protocolVersion` 仍按 MCP 协议协商。

若 `cosim_preflight` 返回 `partial=true` 或 `omitted` 非空，当前接线仅作局部联算。交互式联算可以继续，完整温控验收脚本会在上传前终止。若实际运行才发现省略项，脚本也会将该次运行判为未通过并按原运行编号停止。

## 接口和统一运行时（协议 v2）

本地适配器提供 **23 个工具**（通过 `prelude-request-v2` / `prelude-reply-v2` 与插件唯一图页控制器通信，`protocolVersion: 2`）。旧版 v1 插件仅允许 `cosim_status` 做只读探测，所有写/控制命令均拒写。以 `--list` 及[参数定义](contracts.py)核对字段。

| 用途 | 工具 |
| --- | --- |
| 定位与状态 | `cosim_sessions`、`cosim_status` |
| 空白原理图 | `cosim_place_thermal` |
| 原理图绑定 | `cosim_bindings`、`cosim_apply`、`cosim_preflight` |
| 图纸编辑与回读 | `cosim_sheet_preview`、`cosim_sheet_apply` |
| 器件窗口、固件 | `cosim_open`、`cosim_firmware`、`cosim_cancel_upload` |
| 统一运行控制 | `cosim_start`、`cosim_pause`、`cosim_resume`、`cosim_input`、`cosim_advance`、`cosim_result`、`cosim_stop`、`cosim_close_page` |
| 主控调试 | `cosim_page_debug` |
| 分段电压采集 | `cosim_capture`、`cosim_samples` |
| [模块选择、扫描、调参与导出](../../../docs/manual/analysis-tools.md) | `cosim_analysis`，须提供 `session`、`frame`、`runId` 和 `analysis` 对象 |

`cosim_status` 返回当前普通原理图的 `frame`、`project`、`state`、`runId` 和 `sampleSeq`。只读取选定窗口的状态。

控制条、Prelude 菜单、主控面板、MCP、`cosim eda` CLI 共用一个 `Controller`。暂停期间通过 `cosim_advance` 推进同一时钟，停止时传入 `runId`，避免影响其他运行。

## 图页调试

确认 `cosim_status` 的 `capabilities.pageDebug` 和目标主控的 `debug`，调用 `cosim_start` 并传 `paused=true` 启动图页，保留返回的 `runId`。例如 `cosim_page_debug` 使用参数 `{"session":"S","frame":"F","uid":"U","op":"inspect","core":0}`。替换实际标识。换成 `step` 执行一步，换成 `runToPC` 并传整数 `address` 最多前进 1000 步。仅 `inspect` 可用 `address` 读取 16 字节主 RAM。最后用 `cosim_stop` 停止。已有运行时先暂停，使用同一个 `runId`。

## 从空白原理图开始

单页普通原理图对应 `page=schematic`。已有电路时跳过放置，先用 `cosim_preflight` 检查模型和接线。

```bash
python3 -B server.py cosim_place_thermal '{"session":"S","project":"P","frame":"F"}'
python3 -B server.py cosim_bindings '{"session":"S","frame":"F"}'
python3 -B server.py cosim_preflight '{"session":"S","frame":"F"}'
```

放置命令会在当前空白普通原理图中创建器件和导线。在线工程会同步图纸，操作前确认目标和授权。放置后核对接线并为主控绑定固件。

复测当前图页时可从本目录执行以下命令，要求目标页已搭建并停机。示例使用 TH1、LED1 和 GPIO7。自己的电路先核验位号和预期行为。用例不会放置器件或点击顶部。

```bash
python3 -B run_case.py --session S --project P --frame F --case ../../examples/acceptance/thermal-lab.json
```

## 电源入口与电子负载

先在普通原理图的「器件与引脚映射」确认供电或负载端子。使用当前会话、图页和同一个运行编号。以下命令接通 EL1，并把直流入口 J1 调到 6 V。请按已确认的模型、实际位号和测试目标选用。

```bash
python3 -B server.py cosim_input '{"session":"S","frame":"F","runId":"R","ref":"EL1","name":"closed","value":1}'
python3 -B server.py cosim_input '{"session":"S","frame":"F","runId":"R","ref":"J1","name":"volts","value":6}'
```

图页 `closed` 取数字 0 或 1。入口可改 `volts`、`limitMa`、`ohms`，负载可改 `value`（按当前模式使用 mA、Ω 或 W）。临时设置在停机后失效。独立 CLI 的验收文件按 `uid` 选件，`closed` 使用布尔值。见[接线、时序和判据](../../../docs/manual/power.md)。

## 客户端接入

按[操作手册](../../../docs/manual/headless.md#配置-prelude-mcp)配置 Prelude MCP，使用 `--eda` 启用本目录的图页适配器。

默认在 D 盘的 `Program Files/lceda-pro` 寻找客户端，安装在其他位置时设置 `LCEDA_PRO_EXE`。只有实际调用工具时才会启动官方 stdio 子进程。同一个 MCP 连接按顺序复用该进程。桥接层只暴露固定命令，调用者无法提交脚本或指定其他扩展。

## 让 AI 获取验收提示词

在支持 MCP 提示词的客户端选用 `cosim_thermal_led`。可填写传感器位号 `sensor` 和 LED 位号 `lamp`，也可留空让 AI 先核对图纸。请另外指定允许操作的工程和图页。获取提示词仅返回文字，不连接 EDA 或启动仿真。

MCP 客户端可用 `prompts/list` 列出提示词，再用 `prompts/get` 获取。下面两条是协议请求示例。把 `TH9`、`D8` 换成实际位号。

```json
{"jsonrpc":"2.0","id":1,"method":"prompts/list","params":{}}
```

```json
{"jsonrpc":"2.0","id":2,"method":"prompts/get","params":{"name":"cosim_thermal_led","arguments":{"sensor":"TH9","lamp":"D8"}}}
```

完整的[验收步骤与报告格式](../../../docs/reference/verification/README.md)说明如何核对两次 29 °C 时不同的 LED 状态。

## 在当前原理图验收

1. 读取 `cosim_sessions` 与 `cosim_status`，确认窗口、工程、`frame` 与 `capabilities.schematicRun`。检查 `cosim_bindings` 列出的位号、器件 UID 和引脚。必要时在停机状态按 `cosim_apply` 的参数提交绑定。
2. 仅在获得改图授权后调用 `cosim_sheet_preview`。核对受影响位号、网络和端点，再以相同 `ops` 和预览返回的 `sheetVersion` 调用 `cosim_sheet_apply`。切页、版本不匹配或无法安全恢复的删除请求会被拒绝。修改后重读图纸并重新预检。
3. `cosim_preflight` 通过后，按需用 `cosim_firmware` 绑定程序。`cosim_start` 可传 `paused=true`。用同一个 `runId` 调用 `cosim_input`、`cosim_advance` 和 `cosim_result`。通过 `cosim_stop` 停止。
4. 阅读[原理图接入](../../../docs/manual/schematic.md)和[命令参考](../../../docs/manual/headless.md)。联算时不启动额外进程执行第二份电路。

## 显式打开器件窗口

在当前原理图调用 `cosim_open`，`ref` 使用图中实际位号。

```bash
python3 -B server.py cosim_open '{"session":"S","frame":"F","ref":"U9"}'
python3 -B server.py cosim_open '{"session":"S","frame":"F","ref":"TH9"}'
python3 -B server.py cosim_open '{"session":"S","frame":"F","ref":"LA1"}'
```

## 用逻辑分析仪采集电压

先在原理图接好分析仪参考地和待测信号。核对原理图页与仪器位号并加载固件后，按下列顺序启动图页并保持暂停，采集 100 ms。如需同步采集示波器，在推进前再给 SC1 发相同的采集请求。采集不依赖仪器窗口是否打开。

```bash
python3 -B server.py cosim_start '{"session":"S","frame":"F","paused":true}'
python3 -B server.py cosim_capture '{"session":"S","frame":"F","ref":"LA1","ms":100}'
python3 -B server.py cosim_advance '{"session":"S","frame":"F","us":100000}'
python3 -B server.py cosim_result '{"session":"S","frame":"F"}'
```

`cosim_capture` 的 `ms` 取 1 至 5000 的整数，设为 0 可提前结束本段采集。本例保持暂停，仿真时钟只在 `cosim_advance` 时推进，超过 250 ms 需分次推进。从 `cosim_result.instruments` 中按 `ref` 找到仪器，确认该项的 `segment.done` 为真后，在本次运行停止前读取。若 `full` 为真，记录缓冲已满，请按 `start` 与 `end` 核对实际覆盖范围。

取同一仪器记录的字符串 `startedAt` 和正整数 `segment.id` 替换下面的 `T` 和 `1`。从 `index=0` 开始，按 `ceil(segment.count / 512)` 页读取，页码范围为 0 到 127。请在新一段采集或停止验收之前读完。

```bash
python3 -B server.py cosim_samples '{"session":"S","frame":"F","ref":"LA1","startedAt":"T","id":1,"index":0}'
python3 -B server.py cosim_stop '{"session":"S","frame":"F"}'
```

每页 `rows` 最多 512 行，格式为 `[time_ps, D0, D1, D2, D3]`。时间为绝对仿真时间，单位皮秒。通道值是相对分析仪参考地的电压，单位伏。未接通道返回 `null`，不能当作低电平。记录按电压变化生成，相邻行的时间间隔可能不同。出现异常也应停止本次启动的验收。

## 运行温控灯脚本

在当前目录运行 [run_case.py](run_case.py)，用 `--frame` 指定当前原理图页 UUID。

```bash
python3 -B run_case.py --session S --project P --frame F
```

使用同一会话、工程和图页。请先核对主控固件、模型绑定及实际位号与用例一致。

离线回归使用 Python 3.11+ 运行 `python3 -B -m unittest discover -s tools/eda-cosim-mcp -v`，在仓库的 `src/` 目录执行。测试模拟 SDK 应答，不启动嘉立创。
