# AI 用独立 MCP 复测电路

[本机服务](../../../src/tools/cosim-mcp/server.mjs)用 Node.js 24 运行，标准输入输出传输逐行 JSON-RPC。它和[命令行](../cli/README.md)共用预检、执行器和[验收判据](../verification/README.md)。启动和仿真均可离线，无需嘉立创客户端、图页或工程标识。

控制桌面端指定工程时请用[图页 MCP](../../../src/tools/eda-cosim-mcp/README.md)。两种入口的配置和时钟区别见[操作手册](../../manual/headless.md)。

## 接入与复现

需要调试固件时，先看[多芯片调试教程](../../../src/tools/debug/README.md)。以 `--resources lab/debug-engines` 启动，查询 `cosim_capabilities` 中的 `experimental` 获取扩展型号。用 `cosim_debug_start` 加载相应电路与清单，再用 `cosim_debug_inspect`、`cosim_debug_step`、`cosim_debug_run_to`、`cosim_debug_input` 和 `cosim_debug_advance` 检查程序，用 `cosim_debug_stop` 释放会话。调试资源、旧版验收资源需分别匹配各自清单的摘要。

F429 模型已在同一装配器中注册。按[课堂说明](../../../src/examples/f429/README.md)准备资源，启动时指定 `--resources lab/stm32-f4`。用原有四个工具即可核对寄存器、内存、UART 和支路，复测案例见[独立进程测试](../../../src/tests/f429/assembly.test.mjs)。

先按[构建说明](../../../src/README.md#固件与模型)准备资源，在仓库的 `src/` 目录运行下列测试。测试会实际启动 MCP 与 CLI，比较按键错接、修复和温控实验的逐步判据和全部观测。

```bash
node --test --test-isolation=none tests/mcp/stdio.test.mjs
```

工程师为客户端选择专用资源目录，只放已核准的固件和引擎。按键示例需要 `button.bin` 与 `stm32f103.wasm`。温控示例还要准备 `hal.bin`。支持 TOML 配置的 MCP 客户端如 Codex 可使用以下配置，将两处示例路径换成实际绝对路径。客户端进程应能找到 Node.js 24。

```toml
[mcp_servers.cosim]
command = "node"
args = ["/opt/prelude/src/tools/cosim-mcp/server.mjs", "--resources", "/opt/cosim-resources"]
```

开发时可直接运行 `node tools/cosim-mcp/server.mjs`，默认使用仓库内的 `lab/stm32-f1` 及其 `hal` 子目录。启动后等待客户端发送 `initialize`、`notifications/initialized`、`tools/list` 和 `tools/call`。示例请求如下。

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"cosim_capabilities","arguments":{}}}
```

| 工具 | arguments 字段 | 用途 |
| --- | --- | --- |
| `cosim_capabilities` | 无 | 查询已装配的器件、引擎、版本及资源需求 |
| `cosim_validate` | `circuit`、`assets` | 检查电路、主控、绑定和资源摘要 |
| `cosim_verify` | 同上，另加 `case`，可选 `previousRunId` | 执行并返回运行 ID、逐步判据、首个偏差与停止状态 |
| `cosim_report` | `runId` | 读取该次完整报告，成功采集时含原始 `evidence` |

核对自有电路时，可向 `cosim_verify` 提交[版本 2 的测量用例](../../../src/examples/verification/pin.case.json)。按[测量对象](../verification/README.md#按测量对象写判据)选择引脚电压、引脚总电流、支路压降、电流或功率。原始电阻数据在 `cosim_report` 返回的 `evidence.samples[i].loads`，其他支路在 `branches`。v2 默认且仅使用 `explicit` 策略。v1 未指定 `policy` 时保留旧版判据，也可指定 `explicit`。

## 按键错接与修复

1. 先查询能力。将[错误接线](../../../src/examples/verification/button-wrong.json)和[资源清单](../../../src/examples/headless/button.assets.json)的 JSON 内容作为 `circuit` 和 `assets` 两个对象交给预检。预检通过只说明满足启动条件。
2. 传入相同两项和[按键用例](../../../src/examples/verification/button.case.json)对象 `case`，运行 `cosim_verify`。保存返回的 `runId`。首个偏差在 80 µs，KEY 网络上 U1 的端口 0 期望高，实测低。
3. 仅将 SW1 的 B 端从 BROKEN 改接 KEY，得到[修复版](../../../src/core/circuit/examples/button.json)。复用原清单和用例，把前次 ID 作为 `previousRunId` 再验收。新结果应为 `pass`，`comparison.firstDifference` 保留前次偏差，`comparison.change` 标明端子和网络变化。
4. 用两个 ID 分别读取完整报告，核对用例摘要、输入、端口和灯电流。复测允许原样重跑、改一个端子或替换一份固件。更改判据、模型、引擎或同时改接线和固件会返回 `retest_locked`。不传前次 ID 会开始独立实验。

工具结果见 `result.structuredContent`。工具参数错误或预检失败时 `isError` 为真，查看 `error.code`。执行成功返回报告时另看 `status`，明确违反判据为 `fail`，缺资源、缺观测或未确认停止时不能判通过。AI 应报告首个偏差和证据，单凭灯灭无法证明通信故障保护生效。仿真结论限于指定电路、固件和模型，实板仍需单独验证。

## 复核温控回差

将[温控电路](../../../src/core/circuit/examples/thermal.json)、[资源清单](../../../src/examples/verification/thermal.assets.json)和[五步用例](../../../src/examples/verification/thermal.case.json)作为独立实验提交。温度依次为 22.5、29、30、29、28 °C，每步推进 200 ms。报告应显示五个窗口的新增读取次数为 10、11、10、11、10，U1 端口 5 依次为低、低、高、高、低。升温与降温途经 29 °C 时灯态不同。最后一次采样到达 1,000,000 µs，确认停止后再核对完整报告。

## 复核屏幕输出

先[构建双屏示例](../../../src/examples/display/README.md#离线构建与回放)，用 `node tools/cosim-mcp/server.mjs --resources lab/display` 启动独立服务。将[电路](../../../src/examples/display/circuit.json)、构建生成的 `screens.assets.json`、[显式判据](../../../src/examples/display/verify.json)分别作为 `circuit`、`assets`、`case` 对象传给 `cosim_verify`。在同一进程用返回的 `runId` 调 `cosim_report`。按 UID 查看 `evidence.samples[].displays`，可读回打包像素、字符行及背光。只收到 ACK 无法证明画面正确。[进程间回归](../../../src/tests/display/mcp.test.mjs)核对了该报告与直接调用的完整帧和证据摘要。

## 使用边界

- 参数只接收数据。资源使用清单内的文件名与 SHA-256。工具无目录选择、写图、任意脚本、实机串口或联网操作。报告含固件输出，接入 AI 前确认允许共享的内容。
- 每个进程仅在内存中保留最近 16 份报告。跨进程、过期或未知 ID 返回 `unknown_run`。需长期留证可用 CLI 的 `--out` 独立复跑。
- 单条请求最多 1 MiB，报告最多 4 MiB。电路最多 128 个元件、4 个主控和 64 份资源。用例最多 64 步，每步最多 64 个输入和 64 条检查，仿真合计最多 5 秒。每步沿用 CLI 的默认事件预算，当前为 200 万。MCP 在推进时还会检查 15 秒墙钟预算。
