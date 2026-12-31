# Prelude MCP 图页工具

图页适配器让外部 Agent 通过嘉立创专业版的官方 MCP 调用已安装的 Prelude 插件。需要支持该接口的插件和 Python 3.10+，无需 pip、常驻服务或网络端口。正常在 EDA 内操作插件时无需运行本工具。

`initialize` 返回的 `serverInfo.version` 与同一源码版本的 Prelude 插件同步。该值表示本地适配器的版本，不代表当前客户端已安装的版本。`protocolVersion` 仍按 MCP 协议协商。

## 接口和统一运行时（协议 v2）

本地适配器提供 **23 个工具**（通过 `prelude-request-v2` / `prelude-reply-v2` 与插件唯一图页控制器通信，`protocolVersion: 2`）。旧版 v1 插件仅允许 `cosim_status` 做只读探测，所有写/控制命令均拒写。以 `--list` 及[参数定义](contracts.py)核对字段。

| 用途 | 工具 |
| --- | --- |
| 定位与状态 | `cosim_sessions`、`cosim_status` |
| 空白仿真页 | `cosim_place_thermal` |
| 原图与仿真页 | `cosim_convert`、`cosim_bindings`、`cosim_apply`、`cosim_preflight` |
| 图纸编辑与回读 | `cosim_sheet_preview`、`cosim_sheet_apply` |
| 器件窗口、固件 | `cosim_open`、`cosim_firmware`、`cosim_cancel_upload` |
| 统一运行控制 | `cosim_start`、`cosim_pause`、`cosim_resume`、`cosim_input`、`cosim_advance`、`cosim_result`、`cosim_stop`、`cosim_close_page` |
| 主控调试 | `cosim_page_debug` |
| 分段电压采集 | `cosim_capture`、`cosim_samples` |

`cosim_status.nativePlayback` 记录当前图页已接入的原生状态（`running`、`paused`），未接入为 `detached`。Windows 专业版 4.1.128 检测到已启用的原版 SimulIDE 时，从 Prelude 启停会请求对应的顶部操作。用顶部暂停，再从主控或 MCP 继续，运行编号应保持不变。仅装 Prelude 时可从主控、菜单或 MCP 联算，原生灯体和圆形播放栏受宿主引擎检查限制。

五个入口（EDA 顶部、Prelude 菜单、主控面板、MCP、`cosim eda` CLI）共享同一个 `Controller` 运行状态机（`idle -> starting -> running <-> paused -> stopping -> idle`）和唯一的 `runId` / `sampleSeq`。`cosim_start` 支持可选 `paused=true` 停在 0 µs 暂停态；`cosim_stop`、`cosim_pause`、`cosim_resume`、`cosim_input`、`cosim_advance`、`cosim_result`、`cosim_capture`、`cosim_samples`、`cosim_page_debug` 均支持传入 `runId` 防止误控旧运行。`cosim_cancel_upload` 仅取消未完成的固件上传，`cosim_close_page` 才解除图页绑定。`mode` 与 `clock` 均为 `unified`。

## 图页调试

确认 `cosim_status` 的 `capabilities.pageDebug` 和目标主控的 `debug`，调用 `cosim_start` 并传 `paused=true` 启动图页，保留返回的 `runId`。例如 `cosim_page_debug` 使用参数 `{"session":"S","frame":"F","uid":"U","op":"inspect","core":0}`。替换实际标识。换成 `step` 执行一步，换成 `runToPC` 并传整数 `address` 最多前进 1000 步。仅 `inspect` 可用 `address` 读取 16 字节主 RAM。最后用 `cosim_stop` 停止。已有运行时先暂停，使用同一个 `runId`。

## 从空白仿真页开始

示例图在原生 SimulIDE 页识别为 `page=lab`。已接好的示例页跳过放置和转换。仅在用户指定并允许写入的空白页，用 `cosim_status` 核对工程和图框后执行放置。用读到的会话、工程和图框标识替换 S、P、F。

```bash
python3 -B server.py cosim_place_thermal '{"session":"S","project":"P","frame":"F"}'
python3 -B server.py cosim_bindings '{"session":"S","frame":"F"}'
python3 -B server.py cosim_preflight '{"session":"S","frame":"F"}'
```

该命令会在当前页创建 16 个原生实例和 14 组连接。在线工程会同步图纸。示例模式的绑定信息只读，按模型脚号和实际脚号返回接线，改接线用原生编辑器。固件可通过 `cosim_firmware` 指定主控和本地文件，也可双击主控导入。原生验证由「Prelude → 运行 → 开始」，调用 `cosim_result` 确认固件日志与电流。

复测当前图页时可从本目录执行以下命令，要求目标页已搭建并停机。示例使用 TH1、LED1 和 GPIO7。自己的电路先核验位号和预期行为。用例不会放置器件或点击顶部。

```bash
python3 -B run_case.py --session S --project P --frame F --case ../../examples/acceptance/thermal-lab.json
```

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

## 从原图执行验收

先在目标窗口打开已保存的原图和同一工程中空白或配对的 SimulIDE 页，切回原图。示例采用 Bash，在当前目录运行。用实际返回的窗口、工程、原图及图框标识替换 S、P、A、F。每次独立运行 CLI 都会新建官方连接，批量验收建议复用 stdio。

```bash
python3 -B server.py --list
python3 -B server.py cosim_sessions
python3 -B server.py cosim_status '{"session":"S"}'
python3 -B server.py cosim_convert '{"session":"S","project":"P","source":"A"}'
python3 -B server.py cosim_status '{"session":"S"}'
python3 -B server.py cosim_bindings '{"session":"S","frame":"F"}'
```

0.10.0 集成包允许在已停止的配对页原位换主控。先用 `cosim_bindings` 读取每个 UID 的选择和模型。根据模型的 `target` 区分 `esp32c3` 与 `esp32s3`，按 `pins[].role` 查找所需端口的 `number`，再将该模型号映射到实际图纸脚号。不要把 GPIO 数值直接写成模型号。可从 `variants[uid][profile]` 取回保存的映射再核验。提交全部实例的绑定后，核对 `cosim_status.controllers` 中的目标、架构、引擎和固件。用 `cosim_preflight` 检查图页并重新导入对应的固件。已运行的会话会拒绝改绑。

温控灯示例按目标使用不同固件。S3 使用 IO8、IO9 和 IO38，C3 使用 IO5、IO6 和 IO7，分别接 SDA、SCL 和 LED 支路。用户自有固件按其实际设置核对。下文的固定用例应匹配所选固件。

若状态是 `draft`，先核对器件 UID、模型及引脚。用 `cosim_apply` 提交完整的 `bindings`，各 UID 对应 `{"profile":"模型 ID","pins":{"模型脚号":"真实脚号"}}`。仅在确实要复用时传入 `remember` 的 UID 列表。转换时传 `manual:true` 可手动映射。核对已配对的图框后继续。

```bash
python3 -B server.py cosim_preflight '{"session":"S","frame":"F"}'
```

仅在状态返回 `capabilities.preflight:true` 时调用此工具。核对 `ok` 和 `issues` 再运行下面的命令。遇到 `empty-value` 按 `ref` 和 `property` 定位器件。预检会重读实际图页，不改图，`nativeErc` 为 `not-run`。旧版用例脚本将缺少的预检记为 `unavailable`。

```bash
python3 -B server.py cosim_firmware '{"session":"S","frame":"F","path":"/path/to/merged.bin"}'
python3 -B server.py cosim_start '{"session":"S","frame":"F","paused":true}'
python3 -B server.py cosim_advance '{"session":"S","frame":"F","us":250000}'
python3 -B server.py cosim_result '{"session":"S","frame":"F"}'
python3 -B server.py cosim_stop '{"session":"S","frame":"F"}'
```

`cosim_firmware` 只读取显式指定的本地普通文件。STM32 的 `path` 可指向 `.bin` 或 Intel HEX `.hex`，ESP 仍使用合并 BIN。输入文件上限为 4 MiB，按最多 128 KiB 分块确认。HEX 需从目标主 Flash 基址包含向量表，详见[导入说明](../../../docs/manual/firmware.md)。服务不会把目录路径发给插件，也不会回传固件内容。使用内置示例时用 `"example":"thermal"`、`"example":"pwm"`、`"example":"displays"` 或 `"example":"buses"` 替换 `path`，分别对应温控灯、PWM 与仪器、LCD 与 OLED、三总线与 OLED。PWM 与双屏需要 ESP32-C3，三总线使用 STM32F429IG，调用前核对[配套工程](../../../examples/README.md)。

多主控从状态的 `controllers` 逐一确认目标，传 `ref` 或 `uid`。两者同时提供时要指向同一颗。若需要导入同名镜像，仍按实例分别上传。待所有主控均有文件后再启动一次。中断上传可用 `cosim_cancel_upload` 取消，不会替换已校验的旧固件。

```bash
python3 -B server.py cosim_firmware '{"session":"S","frame":"F","ref":"U9","path":"/path/to/tx.bin"}'
python3 -B server.py cosim_firmware '{"session":"S","frame":"F","ref":"IC8","path":"/path/to/rx.bin"}'
```

`cosim_start` 默认持续运行。上例传入 `paused=true` 以便逐段推进。每次 `cosim_advance` 前进 1 至 250000 微秒。可在两次推进间用 `cosim_input` 传入 `session`、`frame`、实际位号 `ref`、设备参数名 `name` 和数值 `value`。检查 `cosim_result` 后停止。请求超时不会自动重发，先核对窗口与状态。结果及串口日志可能含工程数据，只交给可信的 MCP 客户端。

活动验收中支持按位号调整传感器的 `temperature` 或 `humidity`、开关的 `closed` 以及非零电阻的 `ohms`（1 至 100000000 Ω）。电阻变化仅作用于本次验收，需再推进后读取支路结果。例子中的 R3 换成当前实验的实际位号。

```bash
python3 -B server.py cosim_input '{"session":"S","frame":"F","ref":"R3","name":"ohms","value":1000}'
python3 -B server.py cosim_advance '{"session":"S","frame":"F","us":10}'
python3 -B server.py cosim_result '{"session":"S","frame":"F"}'
```

## 显式打开器件窗口

在已配对的仿真页调用 `cosim_open`，`ref` 使用原图上的实际主控、传感器位号或仿真图上已接入的逻辑分析仪位号。这个命令只打开窗口，不导入固件、不启动仿真，也不会自动接线。

```bash
python3 -B server.py cosim_open '{"session":"S","frame":"F","ref":"U9"}'
python3 -B server.py cosim_open '{"session":"S","frame":"F","ref":"TH9"}'
python3 -B server.py cosim_open '{"session":"S","frame":"F","ref":"LA1"}'
```

## 用逻辑分析仪采集电压

先在仿真图接好分析仪参考地和待测信号。核对图框与仪器位号并加载固件后，按下列顺序启动图页并保持暂停，采集 100 ms。如需同步采集示波器，在推进前再给 SC1 发相同的采集请求。采集不依赖仪器窗口是否打开。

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

在当前目录运行 [run_case.py](run_case.py)，根据当前图页二选一。默认读取[温控灯 JSON](../../examples/acceptance/thermal-led.json)。如位号不同，先复制用例并更新 `sensor` 和 `lamp`，再用 `--case` 指定副本。

```bash
python3 -B run_case.py --session S --project P --source A
python3 -B run_case.py --session S --project P --frame F
```

`--source` 从匹配的原图转换并复核目标，`--frame` 直接使用当前已配对图框。草稿需先确认映射。可加 `--firmware /path/to/merged.bin` 验证遵循相同 `THERMO` 串口格式的温控固件。脚本逐步核对新增读取、串口、GPIO 和 LED，结束后输出 JSON。只有全部步骤通过且确认停机才返回退出码 0。该脚本不验收顶部原生控件和动画。

离线回归使用 Python 3.11+ 运行 `python3 -B -m unittest discover -s tools/eda-cosim-mcp -v`，在仓库的 `src/` 目录执行。测试模拟 SDK 应答，不启动嘉立创。
