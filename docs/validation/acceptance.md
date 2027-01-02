# 固件和传感器的 CI 验收

维护者先打开 PR 的 **Checks → Firmware and sensors**。在本次 Actions 运行摘要中找贡献者登记的用例名，下载 `prelude-acceptance`，打开其中的 `report.json`。数字电源另有 `power.json`，核对七步的 `steps[].checks`、`status` 和 `stopped`。报告保留 7 天。即使全部检查为绿色，也要确认新固件和新器件实际出现在报告中。

数字电源检查还会生成 [PID 同工况对照](../manual/pid-firmware.md) 的 HTML、CSV 和 JSON。对照两次运行时核对输入和负载的切换时刻、固件确认的增益与响应数据。分析报告用于查看过程，是否通过按自动化断言和检查结果判断。见[手动生成工具、教程及报告包](../manual/analysis-tools.md#回归与交付)。

## 审核一份报告

| 看哪里 | 通过条件 | 需要退回的例子 |
| --- | --- | --- |
| `suites[].name`、`firmware`、`resources` | 本次提交的用例、主控 UID、目标、引擎、镜像及 SHA-256 对得上 | PR 新增了固件，实际只执行了旧用例 |
| `status`、`steps`、`stopped` | 正常接线每步都有观测，全部断言通过且会话已停止 | 只有编译成功，或缺一条原定的观测 |
| `controls[]` | 每个故障的 `ok` 都是 `true`，断线后 `status` 为 `fail`，`firstDifference` 命中预先写明的时刻、位置和实测值 | 断线仍通过、在别处报错、仿真中断或未取得证据 |
| 顶层 `ok` 和 `missing` | 完整运行时 `ok: true` 且 `missing: []` | 新登记模型没有成功的断线对照 |

例如，[F429 外部中断用例](../../src/examples/f429/generator/check.case.json)要求 200 µs 时 U1 的 IRQ 8 已触发一次。程序保持不变，只断开 FG1.OUT，触发次数应变为 0。这时报告中的 `controls[0].status` 为 `fail`，而 `controls[0].ok` 为 `true`，说明测试确实能发现这根断线。用例和对照都符合预期时，整组才通过。

还要复查 PR 有没有同时放宽判据、删掉检查或换成旧固件。对照规格书、原始测量或已知参考电路确认预期值，特别是地址、单位、容差和时序。修改模型时另验双实例隔离和恢复接线后的结果。需要核对原始采样时按 [CLI 指南](../reference/cli/README.md)在本地重跑。

## 在本地重跑

在仓库根目录运行。基础检查需要 Bash、Node.js 24.14+ 的 24.x 和 Python 3.12。完整验收还需要 curl、Arm GNU 工具链（`arm-none-eabi-gcc`、`arm-none-eabi-objcopy`）和可编译 Wasm 的 Rust。首次运行下载[固定版本源码](../../src/kernel/stm32f1/hal/sources.py)并核验 SHA-256。CI 在 Ubuntu 上安装工具的步骤见[工作流](../../.github/workflows/ci.yml)。

```bash
rustup target add wasm32-unknown-unknown
bash tools/check.sh
bash tools/accept.sh
bash tools/check-power.sh
```

`tools/check-power.sh` 编译[数字电源固件](../../src/examples/f429/digital-power/buck.c)并检查 F429 ADC1、PWM、供电与负载。可用 `POWER_REPORT=out/acceptance/power.json bash tools/check-power.sh` 同时保存本地数值报告。执行每周期的瞬态检查和[七步 CLI 判据](../../src/examples/f429/digital-power/buck.case.json)。在扩展完整回归前运行，确保模拟宿主有可导入的 `buck.hex`。

`tools/check.sh` 检查注册表、传感器 SDK、MCP 接口等。`tools/accept.sh` 重建 F103 和 F429 引擎，在单独的临时目录编译每份固件并运行仿真。它会执行仓库中的构建脚本，审核外部贡献时先阅读脚本或在隔离的 CI 环境中运行。结果在 `out/acceptance/report.json`，临时固件会清理。依赖安装或引擎构建失败时，先查任务日志，可能尚未生成报告。

如手头已有匹配的 F429 引擎、固件和清单，可只复验一组，不需要交叉编译。该命令只核对指定用例，跳过整仓器件覆盖检查，结果另存。

```bash
node tools/accept.mjs \
  --suite src/examples/f429/sensor-buses/acceptance.json \
  --resources src/lab/stm32-f4 \
  --out out/acceptance/sensor-buses.json
```

验收程序返回 `0` 表示通过，`1` 表示判据不符或覆盖不足，`2` 表示有用例未能验证。缺少镜像、引擎、清单或必需观测时不能判通过。

## 如何登记新固件

以 [F429 多总线实验](../../src/examples/f429/sensor-buses/README.md)为模板，在 `src/examples/<系列>/<实验>/` 放入以下文件。

1. 提交固件源码和 [build.sh](../../src/examples/f429/sensor-buses/build.sh)。脚本从 `src/` 启动，`$1` 是本组独占的输出目录，已准备好 `stm32f103.wasm`、`stm32f429.wasm`。把新编译的 BIN 和资源清单写入该目录。清单列出主控、目标、引擎、镜像和资源摘要，参考[清单生成器](../../src/examples/f429/assets.mjs)。新平台还需在工作流提供对应工具链、引擎和资源。
2. 写 [circuit.json](../../src/examples/f429/sensor-buses/circuit.json) 与 [check.case.json](../../src/examples/f429/sensor-buses/check.case.json)。建议至少用两组有区别的输入，检查固件可观测的输出，例如 UART、灯电流、中断计数或 SRAM。每步都要有断言。
3. 写 [acceptance.json](../../src/examples/f429/sensor-buses/acceptance.json)。`circuit` 和 `case` 相对登记文件解析，`assets` 是构建输出的清单文件名。`disconnect` 至少有一项，每次都从原始电路断开一个已连接端子。下面是[外部中断示例](../../src/examples/f429/generator/acceptance.json)。

```json
{
  "circuit": "circuit.json",
  "case": "check.case.json",
  "assets": "generator-exti.assets.json",
  "disconnect": [
    { "uid": "FG1", "pin": "OUT",
      "expect": { "timeUs": 200, "kind": "interrupts", "uid": "U1", "irq": 8, "actual": 0 } }
  ]
}
```

整仓扫描 `src/examples/**/acceptance.json`，也会检查每个 `check.case.json` 旁是否有登记。仅放入源码、BIN 或在插件中加载固件不会自动新增用例。CI 目前演示 F103 四灯、F429 外部中断和 F429 多总线，未覆盖所有 HAL 或 ESP-IDF 工程。

## 如何登记新传感器

先按[组件开发指南](../manual/developer.md)加入驱动、脚号和实例测试。在新实验或现有实验中加入该器件，修改固件实际读取它，并加入正常读数和对应的断线对照。`disconnect.uid` 指断开的器件，`expect.uid` 指出现偏差的观测对象，可能是另一颗器件或主控。测 SRAM 要写 `address`，测引脚要写 `io`，测中断要写 `irq`。

完整运行逐项检查[共享器件目录](../../src/core/devices/catalogue.ts)的 `i2cSensors`、`pinSensors` 和 `storageModules`。当前包含 BH1750、BMP280、DHT11、L3GD20 和 W25Q32JV。其他独立安装的模型、单独的 SDK 定义和 MCU 目标不在这三组内，需要另附对应测试。CI 证明的是所列固件和电路在仿真中的行为。Windows 原生图页、实际器件和实板时序需分别验收。
