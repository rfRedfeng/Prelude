# CLI 与 Prelude MCP

在命令行复现电路后，可以让 AI 在同一个 Prelude MCP 连接中运行用例、定位固件偏差和核对指定图页。

先试一条不依赖固件的 [NE555 自动验收命令](analog.md#用-ne555-观察电容充放电)，核对三个时刻的 LED 电流。

## 按键灯教程

进入仓库的 `src/`，使用 Node.js 24.14 或更新的 24.x。准备 STM32F103 的 `button.bin` 和 `stm32f103.wasm`。换用 STM32 的 Intel HEX 时，将资源清单中对应主控的 `asset` 和资源 `id` 改为实际 `.hex` 文件名，按原文件重新计算 SHA-256。现有开发工作区默认查找 `lab/stm32-f1` 及其 `hal` 子目录。新检出可按 `src/README.md` 的资源复建说明准备归档和工具链。

```bash
node cli/cosim.mjs capabilities
node cli/cosim.mjs validate \
  --circuit core/circuit/examples/button.json \
  --assets examples/headless/button.assets.json
node cli/cosim.mjs verify \
  --circuit core/circuit/examples/button.json \
  --assets examples/headless/button.assets.json \
  --case examples/verification/button.case.json
```

预检应返回 `ok: true`，验收应返回 `status: pass` 和 `stopped: true`。40、80、120、160 µs 时，D1 电流依次约为 **0、3.514、1.250、0 mA**。

用 `examples/verification/button-wrong.json` 替换电路文件，保持其他文件不变。预期在 80 µs 首次失败，PA0 没有读到预期高电平。恢复正常电路复测。一次只改一项，能把现象对应到某根线或某份固件。

### 几种结果的含义

| 结果 | 怎么判断 |
| --- | --- |
| `pass` | 已生成所需证据且满足本用例判据 |
| `fail` | 实际观测与已声明判据不符，查 `firstDifference` |
| `unverified` | 支持能力或观测不足，查缺失项与原始证据 |

## 配置 Prelude MCP

使用与扩展版本一致的 Prelude 源码。把以下配置加入支持 TOML 和 stdio 的客户端，将仓库和资源路径改为本机绝对路径。若以前分别配置过相关工具，保留下面这一项即可。源代码不附带本地调试镜像。

```toml
[mcp_servers.prelude]
command = "node"
args = ["D:/Prelude/src/tools/cosim-mcp/server.mjs", "--eda", "--resources", "D:/Prelude/src/lab/debug-engines"]
```

- 使用 Node.js 24.14+ 的 24.x。`--resources` 指向与固件清单匹配的资源目录。按键灯示例可改为含有 `button.bin` 与 `stm32f103.wasm` 的目录。
- `--eda` 授予图页访问能力。需 Python 3.10+，解释器位置可用 `PRELUDE_PYTHON` 指定。使用图页前启用嘉立创专业版中的 Prelude，客户端安装在非默认位置时设置 `LCEDA_PRO_EXE`。
- 重启连接，通过 `tools/list` 可看到 34 个工具（11 个离线电路工具 + 23 个图页控制器 v2 工具）。仅做本地验证时去掉 `--eda`，无需 Python，客户端无法通过请求自行开启图页权限。
- [分析工具与自动交付](analysis-tools.md)讲解如何用 `cosim_analysis` 或 `cosim eda analysis` 监测当前运行、扫描负载并导出报告。

### 自动验收和调试固件

先用 `cosim_capabilities` 确认装配，`cosim_validate` 预检，再用 `cosim_verify` 仿真并得到运行 ID。通过 `cosim_report` 取完整证据。只改一根线或一份固件后，可以传 `previousRunId` 重跑相同判据。

需要[指令调试](debug.md)时，先准备对应的电路、资源清单、引擎和固件，确认 `--resources` 指向匹配的资源目录。用 `cosim_debug_start` 传入电路与清单对象，保存 `sessionId`，从返回的 `controllers` 取主控 UID 和调试能力。接着用 `cosim_debug_inspect` 读状态，`cosim_debug_step` 执行一步，或用 `cosim_debug_run_to` 指定目标地址。用 `cosim_debug_input` 改输入，`cosim_debug_advance` 推进到**绝对时刻** `timeUs`，最后用 `cosim_debug_stop` 释放会话。

在本地已经备好 `src/lab/debug-engines/` 示例资源时，可从仓库根目录体验同一套 stdio 流程。源码检出不附带这些引擎、ROM 和镜像。

```bash
node src/tools/debug/demo.mjs cube-thermal
node src/tools/debug/demo.mjs c6-gpio
```

第一条运行 F103C8 的 CubeMX 温控程序。30、29、28 °C 时，PA5 所接 D1 电流约为 3.514、3.514、0 mA。第二条运行 ESP32-C6 的 ESP-IDF 开关灯程序，开关闭合后 IO4 变高，IO5 驱动的 LED 亮起。

### 检查当前图页

打开目标单页普通原理图，确认 `page=schematic` 和 `capabilities.schematicRun=true`。`frame` 为当前原理图页 UUID，与 `source` 指向同一页。脚本传 `--frame`。纯电路无需绑定固件。读取工程数据前确认分享范围。操作超时后先检查当前图纸，避免重复写入。

1. `cosim_sessions` → `cosim_status` 定位窗口、工程、原理图页、`protocolVersion=2`、`sheetVersion`、`state`、`runId` 与 `sampleSeq`。用 `cosim_bindings` 核对实例和连接摘要，`cosim_preflight` 预检。获准改图时先停机，用 `cosim_sheet_preview` 预览，再用 `cosim_sheet_apply` 携带预览返回的 `sheetVersion` 和相同操作清单写入。必须核对回读和新的预检结果。
2. 若需恢复内置程序，先确认图页 `state=idle` 且有写入授权。给 `cosim_firmware` 指定 `session`、`frame`、主控 `ref` 和 `example`。01、02、03 的值分别为 `thermal`、`pwm`、`displays`，[04 F429 综合实验](buses.md)用 `buses`。导入自编固件时，用 `path` 替代 `example`。STM32 接受 `.bin` 和 Intel HEX `.hex`，ESP 使用合并 BIN。取消未完成的上传请用 `cosim_cancel_upload`。
3. Prelude 菜单、主控面板、MCP、`cosim eda` CLI 共享同一个图页控制器与 `runId`。控制条和主控面板同步显示运行状态。用 `cosim_start`（可选 `paused=true` 停在 0 µs 暂停态）、`cosim_pause`、`cosim_resume`、`cosim_stop`（带 `runId` 仅停自己拥有的运行）控制同一次仿真。解除图页绑定请用 `cosim_close_page`。
4. 在已暂停的统一运行中，可用 `cosim_advance` 按相对微秒增量推进，或用 `cosim_page_debug` 的 `inspect`、`step`、`runToPC` 检查指定 UID。`cosim_input` 与 `cosim_result`（含 `mode=unified`、`clock=unified`、`sampleSeq`）直接作用于同一运行。
5. CLI 亦可直接复用同一图页适配器：`node cli/cosim.mjs eda status --session S`、`node cli/cosim.mjs eda start --session S --frame F --paused true`、`node cli/cosim.mjs eda stop --session S --frame F --runId <id>`。CLI 退出仅关闭本地桥接，不停止 EDA 内的运行，断联绝不降级离线。

### 局部仿真与器件限值

`cosim_preflight.ok=true` 只代表当前参与范围可以运行。若返回 `partial=true`，须对照 `omitted` 的位号。图页读数也会带上该标记。完整验收应要求没有省略项。允许局部联算时，应明确列出允许省略的位号，并核对主控、负载和反馈支路都已接入。预检与宿主 ERC 分开记录。

先读取 `cosim_bindings`。停机后由 `cosim_apply` 提交完整的实例选择表，保留没有修改的型号和引脚。实例可设 `disabled`、`maxVolts`（V）以及支持反向电流路径的 `maxReverseMa`（mA）。未指定允许电流时只记录，零表示有回流就提醒。电源符号用 `prelude.net` 仅连接网络或用 `prelude.rail` 加 `power.volts`、`power.enabled` 设置电源，`power.allowReverse` 表示电源可吸收回馈。不要给普通网络配置耐压。

另请检查 `warnings`。读数中的 `portHistory.reverse` 按器件记录峰值、方向和微秒时刻，`portHistory.differential` 记录 OUT 相对输入端的最大正压差，`reference` 是稳压器的 IN 或 NE555 的 VCC。该值单位为 V，不能当成倒灌电流。告警见 `warnings`，按同一 `runId` 可继续推进。参考[接线及实测读数](power.md#辨别回馈与芯片倒灌)。

**给 AI 的任务示例**

> 先确认当前项目、原理图页和 U1 的固件，不修改接线。若图页正在运行，仅读取状态。否则用 `cosim_start` 启动本图页并记下 `runId`，在同一次运行中把温度依次设为 30、29、28 °C，每次等到新日志后记录 LED 支路电流。指出首次不符的读数，并在结束时停止你创建的会话。
