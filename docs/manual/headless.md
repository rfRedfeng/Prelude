# CLI 与 Prelude MCP

在命令行复现电路后，可以让 AI 在同一个 Prelude MCP 连接中运行用例、定位固件偏差和核对指定图页。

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
- 重启连接，通过 `tools/list` 可看到 28 个工具。仅做本地验证时去掉 `--eda`，无需 Python，客户端无法通过请求自行开启图页权限。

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

继续使用上面的连接。读取工程数据前确认分享范围。图页操作超时后先检查工程状态，避免重复写入。

1. `cosim_sessions` → `cosim_status` 定位窗口、工程和图框。用 `cosim_bindings` 核对实例与网络，`cosim_preflight` 预检。转换、放置或应用映射会写图，只在获准的工程副本上使用。
2. 若需恢复内置程序，先确认图页未在运行且有写入授权。给 `cosim_firmware` 指定 `session`、`frame`、主控 `ref` 和 `example`。01、02、03 的值分别为 `thermal`、`pwm`、`displays`，[04 F429 综合实验](buses.md)用 `buses`。导入自编固件时，用 `path` 替代 `example`。STM32 接受 `.bin` 和 Intel HEX `.hex`，ESP 使用合并 BIN。图页 MCP 输入文件上限为 4 MiB。固件绑定和开始运行分开操作。
3. 如果 `hostActive` 为真且图页已就绪，检查 `cosim_status` 中的 `hostClock.control`。`prelude` 表示从主控面板或「Prelude → 运行」启动，`eda` 表示由原生播放事件启动。这个字段只记录启动来源。用 `hostClock.phase`、`hostClock.us` 和 `cosim_result` 核对 Prelude 的实际进度。4.1.128 的原生播放栏不会跟随扩展状态通知。若使用了[可选 Windows 助手](troubleshooting.md#顶部播放与联算)，请先停止两端并退出助手，再切换到 MCP 独立验收。
4. 要由 MCP 独立控制该页，调用 `cosim_start`，用 `cosim_input` 改变输入。`cosim_advance` 的 `us` 是本次推进的**相对增量**。用 `cosim_result` 看日志和电流，必要时用 `cosim_capture`、`cosim_samples` 读取分段电压。
5. 图页支持 `pageDebug` 且主控有调试能力时，用 `cosim_page_debug` 的 `inspect`、`step`、`runToPC` 检查指定 UID。最后 `cosim_stop`。图页运行、手动调试和 MCP 验收互斥。

**给 AI 的任务示例**

> 先确认当前项目、图框和 U1 的固件，不修改接线。若图页正在运行，仅读取状态。否则在同一次独立验收中把温度依次设为 30、29、28 °C，每次等到新日志后记录 LED 支路电流。指出首次不符的读数，并在结束时停止你创建的会话。
