# 独立求解与 AI 验收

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

## 给 AI 的 MCP 调用顺序

在支持 stdio MCP 的客户端设置 Node.js 命令，将资源目录换成本机绝对路径。

```toml
[mcp_servers.cosim]
command = "node"
args = ["/opt/prelude/src/tools/cosim-mcp/server.mjs", "--resources", "/opt/cosim-resources"]
```

先用 `cosim_capabilities` 确认装配，`cosim_validate` 预检，再用 `cosim_verify` 仿真并得到运行 ID。通过 `cosim_report` 取完整证据。只改一根线或一份固件后，可以传 `previousRunId` 重跑相同判据。

需要读取嘉立创当前指定图页时，使用`src/tools/eda-cosim-mcp` 中的图页工具，按本机安装路径配置 `LCEDA_PRO_EXE`。原生 ERC、菜单、窗口和显示效果分别在客户端复核。
