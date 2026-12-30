# CLI、独立 MCP 与图页 MCP

CLI 和独立 MCP 都可以读取 CircuitIR、固件资源清单和测试用例。嘉立创图页 MCP 用于读取和验收桌面端指定的仿真页。

## 按键灯教程

进入仓库的 `src/`，使用 Node.js 24.14 或更新的 24.x。准备 STM32F103 的 `button.bin` 和 `stm32f103.wasm`。现有开发工作区默认查找 `lab/stm32-f1` 及其 `hal` 子目录。新检出可按 `src/README.md` 的资源复建说明准备归档和工具链。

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

## 独立 MCP

在支持 stdio MCP 的客户端设置 Node.js 命令，将资源目录换成本机绝对路径。

```toml
[mcp_servers.cosim]
command = "node"
args = ["/opt/prelude/src/tools/cosim-mcp/server.mjs", "--resources", "/opt/cosim-resources"]
```

先用 `cosim_capabilities` 确认装配，`cosim_validate` 预检，再用 `cosim_verify` 仿真并得到运行 ID。通过 `cosim_report` 取完整证据。只改一根线或一份固件后，可以传 `previousRunId` 重跑相同判据。

需要[指令调试](debug.md)时，先准备对应的电路、资源清单、引擎和固件，确认 `--resources` 指向匹配的资源目录。用 `cosim_debug_start` 传入电路与清单对象，保存 `sessionId`，从返回的 `controllers` 取主控 UID 和调试能力。接着用 `cosim_debug_inspect` 读状态，`cosim_debug_step` 执行一步，或用 `cosim_debug_run_to` 指定目标地址。用 `cosim_debug_input` 改输入，`cosim_debug_advance` 推进到**绝对时刻** `timeUs`，最后用 `cosim_debug_stop` 释放会话。

在本地已经备好 `src/lab/debug-engines/` 示例资源时，可从仓库根目录体验同一套 stdio 流程。源码检出不附带这些引擎、ROM 和镜像。

```bash
node src/tools/debug/demo.mjs cube-thermal
node src/tools/debug/demo.mjs c6-gpio
```

第一条运行 F103C8 的 CubeMX 温控程序。30、29、28 °C 时，PA5 所接 D1 电流约为 3.514、3.514、0 mA。第二条运行 ESP32-C6 的 ESP-IDF 开关灯程序，开关闭合后 IO4 变高，IO5 驱动的 LED 亮起。

## 嘉立创图页 MCP

需要嘉立创专业版及已启用的 Prelude。用 Python 3.10+，将以下路径替换为本机绝对路径。客户端程序位置有变化时设置 `LCEDA_PRO_EXE`。先执行 `python3 src/tools/eda-cosim-mcp/server.py --list` 可离线查看 17 个工具的参数。

```toml
[mcp_servers.prelude_page]
command = "python"
args = ["D:/Prelude/src/tools/eda-cosim-mcp/server.py", "--stdio"]
```

1. `cosim_sessions` → `cosim_status` 定位窗口、工程和图框。用 `cosim_bindings` 核对实例与网络，`cosim_preflight` 预检。转换、放置或应用映射会写图，只在获准的工程副本上使用。
2. 如果 `hostActive` 为真，仿真由顶部控制。查看 `hostClock.us` 和 `cosim_result`，需要单步时先停止顶部会话。
3. 要由 MCP 独立控制该页，调用 `cosim_start`，用 `cosim_input` 改变输入。`cosim_advance` 的 `us` 是本次推进的**相对增量**。用 `cosim_result` 看日志和电流，必要时用 `cosim_capture`、`cosim_samples` 读取分段电压。
4. 图页支持 `pageDebug` 且主控有调试能力时，用 `cosim_page_debug` 的 `inspect`、`step`、`runToPC` 检查指定 UID。最后 `cosim_stop`。顶部、手动调试和 MCP 验收互斥。

**给 AI 的任务示例**

> 先确认当前项目、图框和 U1 的固件，不修改接线。若顶部正在运行，仅读取状态。否则在同一次独立验收中把温度依次设为 30、29、28 °C，每次等到新日志后记录 LED 支路电流。指出首次不符的读数，并在结束时停止你创建的会话。
