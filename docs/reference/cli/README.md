# 独立命令行

在仓库的 `src/` 目录使用 Node.js 24.14 或更新的 24.x 版本。命令行运行[公共会话](../../../src/core/api/README.md)，不需要安装嘉立创客户端、加载插件、打开工程或启动服务。

[F429 课堂快速开始](../../../src/examples/f429/README.md)使用独立资源目录。常规 `run` 步骤可选 `memory` 数组，每项声明主控 `uid`、地址 `address` 和字节数 `bytes`。支持调试的主控同时提供寄存器与累计指令数。`verify` 按[验收判据](../verification/README.md)自动选取内存位置。

`verify` 新用例建议写 `"version": 2`，只核对显式选择的观测，如[引脚与电阻](../../../src/examples/verification/pin.case.json)。v1 用例继续兼容。两种用例都由验收器转换为相同的执行步骤。`run` 的激励格式、电路和资源清单仍为版本 1。

操作当前原理图使用 `node cli/cosim.mjs eda analysis`，需要图页连接及运行编号。网络采样、参数扫描与导出详见[分析工具](../../manual/analysis-tools.md)。离线复测数字电源请用[固件调参用例](../../manual/pid-firmware.md)。

## 第一次运行

先按[资源复建说明](../../../src/README.md#固件与模型)执行 `bash kernel/stm32f1/check.sh` 和 `bash kernel/stm32f1/hal/build.sh`。首次构建可能下载上游归档，以下三条命令均离线运行。

```bash
node cli/cosim.mjs capabilities

node cli/cosim.mjs validate \
  --circuit core/circuit/examples/button.json \
  --assets examples/headless/button.assets.json

node cli/cosim.mjs run \
  --circuit core/circuit/examples/button.json \
  --assets examples/headless/button.assets.json \
  --case examples/headless/button.case.json
```

每条命令向标准输出写一个 JSON 对象。执行成功时 `ok` 为 true。查询、预检或运行错误时退出码为 1，`ok` 为 false，`error` 包含 code、message 和可定位时的 path。缺少资源、摘要错误、无法推进或停机异常都不能返回成功。连续提交同一组文件会创建独立会话。

| 命令 | 用途 | 结果 |
| --- | --- | --- |
| `capabilities` | 查询已装配的组件和引擎 | devices、engines、计时类型、资源和限制。引擎已注册仍需准备字节资源 |
| `validate` | 预检电路、供电、端子、模型、固件和资源摘要 | 规范化电路、按 UID 选择的引擎、警告。此步不运行固件 |
| `run` | 按顺序施加输入并推进仿真 | samples 为原始观测，stopped 为停机确认。产品是否符合预期需另行判定 |
| `verify` | 执行[带判据的用例](../verification/README.md)，可用 `--out` 新建报告目录 | pass、fail、unverified 分别退出 0、1、2。参数错误退出 1，另看 error |
| `eda <subcommand>` | 复用与 Prelude MCP 相同的协议 v2 适配器操作嘉立创图页（`origin: cli`） | 支持 `sessions/status/bindings/preflight/convert/apply/firmware/sheet-preview/sheet-apply/start/pause/resume/stop/cancel-upload/close-page/advance/page-debug/input/result/open/capture/samples/place-thermal`。退出只关闭本地桥接，不停止 EDA 运行，断联不降级离线 |

## 看懂按键灯

[电路](../../../src/core/circuit/examples/button.json)将 SW1 接到 PA0，PA5 经 R1 驱动 D1。[用例](../../../src/examples/headless/button.case.json)每步先施加 inputs 再推进 us 个微秒。us 是增量，返回的 timeUs 是从启动起的累计值。开关使用布尔值 closed，非零可调电阻使用数值 ohms。未改变的输入延续前一步状态。

| timeUs | 输入 | `samples[i].currentsMA.D1` |
| ---: | --- | ---: |
| 40 | 松开 SW1 | 0 mA |
| 80 | 按下，R1 为 330 Ω | 约 3.514 mA |
| 120 | 继续按住，R1 改为 1 kΩ | 约 1.250 mA |
| 160 | 松开 SW1 | 0 mA |

`controllers.U1.ports["5"]` 给出 PA5 的 level、volts、drive、ma 和 quality。悬空或缺失的测量不能当作零。以仿真微秒对齐观测，器件模型和功能计时无法替代实板验证。

## 更换自己的固件

复制[资源清单](../../../src/examples/headless/button.assets.json)，保留 U1 的目标和引擎，将该实例的 asset 改为新的 STM32 主 Flash `.bin` 或 `.hex` 文件名。Intel HEX 需在主 Flash 基址包含向量表，详见[固件说明](../../manual/firmware.md)。在 resources 中登记同一 ID 及文件 SHA-256。可用 `sha256sum` 核对。多主控各占一条 firmware 绑定，名称相同也按 UID 区分。模型与电路的版本写在电路文件中。仅替换固件通常无需更改电路。

默认从 `lab/stm32-f1/` 查找同名文件，再尝试固定的 `hal/` 子目录。可用 `--resources DIR` 指向自己核准的只读资源目录，例如仅放置 button.bin 与 stm32f103.wasm。目录由调用者指定，清单只能写简单的 .bin、.hex、.rom、.wasm 文件名及摘要。链接、脚本、网址和目录路径均不可用。只使用可信来源的引擎及经核对的摘要。

## 给其他入口复用

[组装入口](../../../src/cli/assembly.mjs)安装受信组件并创建装配器。[执行模块](../../../src/cli/index.mjs)导出 capabilities、load、validate 和 execute。宿主先调用 load 读取三个 JSON 文件，或直接传入 `{circuit,assets,case}`。validate 仅需前两项，execute 会逐步推进、采样并在结束时释放。自定义资源目录通过选项 `{root}` 传入。

```bash
node --test --test-isolation=none tests/cli/*.test.mjs
bash tests/cli/standalone.sh
```

[隔离测试](../../../src/tests/cli/standalone.sh)仅复制命令行、核心、芯片包、公开输入与两份本机构建资源到临时目录，不复制扩展目录、图元、工程或 node_modules。检查三个命令、四次采样和错误退出码。测试结束后清理临时文件。
