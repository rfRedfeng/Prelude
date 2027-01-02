# 分析工具与自动交付

用 CLI 或 Prelude MCP 操作当前原理图的同一次运行。各分析窗口和工具共用本页的一份采集。只有明确配置的分析模块会采集数据。[PID 串口调参](pid-device.md)是独立的实物工具，CLI 和 MCP 没有通过它写入实物的命令。仅执行离线检查时可直接跳到[回归与交付](#回归与交付)。

## 连接已有运行

先按[接入手册](headless.md#配置-prelude-mcp)配置客户端，图页工具需 `--eda` 权限。下面的 Bash 示例从仓库根目录执行。

```bash
node src/cli/cosim.mjs eda sessions
node src/cli/cosim.mjs eda status --session S
```

核对当前工程和图页。若需自己新建运行，先在插件内检查接线、绑定和固件，在获准且处于停机状态的图页调用 `eda start --session S --frame F --paused true`。已有运行时先确认用户是否允许修改参数或暂停。下文将 `S`、`F`、`R` 依次换成窗口会话、原理图页标识和当前 `runId`。

```bash
scope=(--session S --frame F --runId R)
prelude_analysis() {
  node src/cli/cosim.mjs eda analysis "${scope[@]}" --analysis "$@"
}
prelude_analysis '{"op":"state"}'
```

MCP 调用 `cosim_analysis`，工具参数与 CLI 的 `--json` 相同。

```json
{"session":"S","frame":"F","runId":"R","analysis":{"op":"state"}}
```

`state` 返回可用网络、器件位号、主控、传感器和当前采集状态。先看 `config` 是否已有配置。`plantProfiles` 给出可用模型和字段，`plants` 给出各模型默认值。`pidFields` 列出仿真固件接口的字段和刻度，检查所选主控的 `pid` 才能知道固件是否已登记。每次启动都要换成新运行编号。写入可附带唯一的 `actionId`。收到超时先读状态，避免重复执行改变仿真时间的操作。

## 监测与负载扫描

以下命令对应[数字电源](power.md)中 U1 控制的降压电路。确认图中实际网络名为 OUT、PWM、GND，负载 EL1 处于恒流模式。例子使用暂停运行，`advance` 和 `sweep` 都会推进同一仿真时钟。

```bash
prelude_analysis '{"op":"configure","modules":["static","transient","pwm","pid"],"net":"OUT","negative":"GND","ref":"R5","drive":"PWM","mcu":"U1","target":2.5,"band":0.04,"intervalUs":10}'
node src/cli/cosim.mjs eda advance "${scope[@]}" --us 16000
prelude_analysis '{"op":"report"}'
node src/cli/cosim.mjs eda input "${scope[@]}" --ref EL1 --name closed --value 1
prelude_analysis '{"op":"sweep","ref":"EL1","name":"value","values":[20,50,100,50,20],"dwellUs":2000}'
prelude_analysis '{"op":"report"}'
```

- `modules` 为要启用的全部模块。可组合 `static`、`transient`、`pwm`、`pid`、`bus`、`plant`。只开 `static` 在读取报告时看工作点，扫描需要至少一个连续采集模块。重新 `configure` 将替换本页的配置和采集记录，已打开的窗口同步更新。只读查看用 `state` 或 `report`。
- `net` 和 `negative` 选电压测点与参考点，默认参考 GND。`ref` 选择监测电流的位号，多支路器件读取首条可用支路。`limitMa` 是电流告警阈值，单位 mA。它不会代替保护电路切断电源。
- `intervalUs` 控制波形记录间隔，范围 0.01 至 1000000 µs。按实际求解时刻采集，保留最近 2048 点。高频 PWM 的占空比和频率由边沿统计，不能拿稀疏趋势点推断电源纹波。
- `sweep` 的 `ref` 选择要改变的器件。`name` 可选电源 `volts`、电子负载 `value`（CC 为 mA，CR 为 Ω，CP 为 W）、电阻 `ohms`、电容 `farads` 或开关 `closed`（0 或 1）。先接通电源或电子负载。电阻可设 1 Ω 至 100 MΩ，电容可设 1 pF 至 10 mF。
- 每次扫描 1 至 32 档，每档保持 1 至 250000 整数微秒，合计至多 1 秒。扫描保留最后档位和电路状态，途中异常先检查当前值与告警。升载再降载可观察保护是否恢复。
- 若希望保留整个扫描过程，调大记录间隔或缩短扫描。导出时检查 `clipped`、`warnings` 及各测量字段。空值表示缺少观测，不能按零处理。

## 手动调参与对照

只对[主动登记接口的固件](pid-firmware.md)调用 `pid`。先检查 `report` 中的 `pid`，再下发完整参数。下面把目标改到 2.2 V，等待固件在控制周期中确认。

```bash
prelude_analysis '{"op":"baseline"}'
prelude_analysis '{"op":"clear"}'
prelude_analysis '{"op":"pid","ref":"U1","kp":0.25,"ki":0.0078125,"kd":1.5,"target":2.2}'
node src/cli/cosim.mjs eda advance "${scope[@]}" --us 5000
prelude_analysis '{"op":"report"}'
```

确认新序号 `seq` 与 `ack` 一致，核对目标值、反馈、占空比与实测输出。参数范围为 Kp 0～2、Ki 0～0.125、Kd 0～8、目标电压 0.1～3.3 V。只收到工具回执无法说明闭环已经稳定。

`baseline` 至少需要两个波形点。`clear` 从当前时刻重建采集及实验对象，保留基线，电路本身不会重新上电。严谨比较两套系数或两份固件时，在同一图纸版本、同一测点和参考网络下重新启动，使用新 `runId` 重新配置采集，重放相同初态与输入时序。切换测点、关闭分析或释放图页会失去基线。

## 复现通用一阶响应

在[被控对象建模](plants.md)的阶跃试验中，确认已暂停，按 `state` 把 `3V3` 换成持续供电的 3.3 V 网络名。选通用一阶、时间常数 0.1 秒、满量程增量 1。使用 `firmware` 表示跟随图上的驱动电压，也可用已接通的电源网络，无需主控。

```bash
prelude_analysis '{"op":"configure","modules":["plant"],"net":"3V3","negative":"GND","intervalUs":1000,"plant":{"kind":"firstOrder","mode":"firmware","supplyV":3.3,"unit":"pu","gain":1,"offset":0,"tauS":0.1}}'
node src/cli/cosim.mjs eda advance "${scope[@]}" --us 100000
prelude_analysis '{"op":"report"}'
```

从首次有效驱动算起，100 ms 后 `plant.value` 应接近 0.632，`plant.unit` 为 `pu`。通用一阶没有电流模型，`plant.ma` 为 `null`。可用 `op=plant` 修改同一对象的参数，换单位或模型要重新 `configure`。

## 总线与物理模型

下列片段分别展示 I²C 电平采集和电机堵转，每次配置只开启所列模块。执行前按 `state` 确认网络名。

```bash
prelude_analysis '{"op":"configure","modules":["bus"],"net":"SDA","drive":"SCL","protocol":"i2c","timeoutUs":5000}'
prelude_analysis '{"op":"configure","modules":["plant","pwm"],"net":"PWM","plant":{"kind":"motor","mode":"firmware","supplyV":3.3}}'
prelude_analysis '{"op":"plant","plant":{"loadNm":0.001,"stall":true}}'
```

- I²C 和 SPI 用 `drive` 指定时钟。SPI 可选片选 `cs` 和模式 `mode` 0～3。UART 用 `net` 取数据并设置 `baud`。三个协议都可以指定电平判定值 `threshold` 和空闲提示时间 `timeoutUs`。
- [被控对象](plants.md)的 `plant.kind` 可选 `firstOrder`、`thermal`、`motor`、`led`，控制方式为 `firmware`、`hysteresis`、`pi` 或 `pid`。模型读取所选网络的驱动电平，不会在原理图增添负载。温控可显式指定温度传感器 `sensor` 位号，需先关闭该器件的随机输入。

## 导出与关闭

```bash
prelude_analysis '{"op":"export","format":"html"}' --out buck.html
prelude_analysis '{"op":"export","format":"csv"}' --out buck.csv
prelude_analysis '{"op":"export","format":"json"}' --out buck.json
prelude_analysis '{"op":"disable"}'
```

HTML 便于浏览，CSV 用于逐点处理，JSON 保留完整分析数据与基线。只有 CLI 的 `--out` 能指定本机新文件，文件名后缀须匹配格式，已有文件不会覆盖。MCP 返回 `format` 与 `content`，不接受文件路径。报告可能包含器件名、固件名和通信数据，分享前请检查。关闭分析后仿真仍在原状态，仅停止自己获准启动的运行。

## 回归与交付

从仓库根目录按以下步骤验证，前两条需要 Node.js 24.14+ 和 Python 3.12。数字电源检查另需 Arm GNU 工具链和 Rust 的 wasm32 目标，参见[电源实验](power.md)。

```bash
bash tools/check.sh
node --test --test-isolation=none src/tests/parity/analysis.test.mjs src/tests/circuit/plants.test.mjs
node --test --test-isolation=none src/extension/build/tests/pid-serial.test.mjs
POWER_REPORT=out/acceptance/power.json bash tools/check-power.sh
node src/tests/circuit/analysis-evidence.mjs out/acceptance/analysis
```

- CI 在拉取请求和主分支推送时核验核心、协议、模拟宿主和离线固件。串口测试使用内存替身和 Linux 伪终端，验证请求、应答、超时与释放。通过后可在 `prelude-acceptance` 下载验收结果、`analysis/report.html`、CSV、JSON 和校验清单。失败时保留已产生的证据，不给出整体验收通过结论。
- 在 GitHub Actions 的 **CI → Run workflow** 勾选交付选项，两个检查任务均通过后才会打包 `prelude-analysis-提交号`。附件保留七天，包含工具源码、静态教程、离线证据、提交号和版本。解压后执行 `sha256sum -c SHA256SUMS`，再进入 `evidence` 复核其中的校验清单。教程解压后从 `dist` 启动本地静态服务。
- 工作流不安装扩展、不发布 Release 或教程。工具附件不含 EEXT、固件、ROM 或引擎镜像，连接图页仍需安装匹配的插件。真实客户端验收和实物验证分开记录。

要从干净检出本地复核交付过程，先执行 `bash tools/accept.sh` 和上面的回归，再按[文档构建说明](publishing.md)用 `DOCS_BASE=/` 构建并检查教程。随后从仓库根目录执行以下命令。输出目录须为新目录，可用 `--output` 另选位置。未提交的本地开发快照加 `--working-tree`，交付记录会注明来源。

```bash
(cd out/acceptance && sha256sum report.json power.json analysis/report.{json,html,csv} > SHA256SUMS)
python3 -B src/tools/prelude/analysis-kit.py
(cd out/analysis-kit && sha256sum -c SHA256SUMS)
(cd out/analysis-kit/evidence && sha256sum -c SHA256SUMS)
```

打包时会解压工具，核对版本和 MCP 清单，并用其中的 CLI 复测 NE555、Buck、Boost、运放和稳压开关五个无固件电路。
