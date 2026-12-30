# 按预先声明的判据验收

先按 [K01 构建说明](../../../src/README.md#固件与模型)准备 HAL 和按键固件。使用 Node.js 24 在仓库的 `src/` 目录运行。下面的例子在临时目录保存独立报告，无需嘉立创工程。验收版本、输入文件、实测值和推断分开保留。

```bash
runs=$(mktemp -d)
button=(--assets examples/headless/button.assets.json --case examples/verification/button.case.json)
node cli/cosim.mjs verify "${button[@]}" --circuit examples/verification/button-wrong.json --out "$runs/wrong"
node cli/cosim.mjs verify "${button[@]}" --circuit core/circuit/examples/button.json --out "$runs/fixed"
node cli/cosim.mjs verify --assets examples/verification/thermal.assets.json --circuit core/circuit/examples/thermal.json --case examples/verification/thermal.case.json --out "$runs/thermal"
node cli/cosim.mjs verify --assets examples/verification/thermal.assets.json --circuit core/circuit/examples/thermal-switch.json --case examples/verification/faults.case.json --out "$runs/recovery"
```

第一条验收命令预期返回 1。SW1 的 B 端接错网络，按键闭合后 80 µs 时 KEY 网络上的 U1 端子 0 应高实低。第二条只改接线，保持用例和资源摘要一致。第三条要求每步有新的传感器读数，29 °C 在升温和降温时的灯态不同。第四条在同一会话两次复接 SDA，既检查错误中断又看灯电流和读数恢复。

## 按测量对象写判据

新建验收用例时在顶层设置 `"version": 2`，只检查各步声明的 `checks`。例如[引脚与电阻用例](../../../src/examples/verification/pin.case.json)只测 PA5 和 R1。即使图中有 LED，也不会自动对其评分。

```bash
node cli/cosim.mjs verify --circuit core/circuit/examples/button.json --assets examples/headless/button.assets.json --case examples/verification/pin.case.json
```

| kind | 选择对象 | field 与方向 |
| --- | --- | --- |
| `pin` | 主控 `uid` 和端子 `io` | `volts` 为对地电压，单位 V。`ma` 为该引脚总电流，正值流出主控，负值流入 |
| `branch` | 器件 `uid`。多支路器件须用 `path` 选择一条，例如 `C → E` | `drop` 为沿路径的压降，单位 V。`ma` 为同向电流，单位 mA。`mw` 为两者乘积，负值表示输出功率 |

两种判据都支持 `equals` 或含端点的 `min` 与可选 `max`。电阻的支路在 `evidence.samples[i].loads` 中，路径 `1 → 2` 对应模型端子 P 到 N。其他支路在 `branches` 中。按读数里的路径选取，不根据器件列表顺序推测。模拟量在数字电平过渡区仍然可以测量。浮空、路径不唯一、缺少所选数据、计时错误、未建模项和停机未确认都不能通过。见[纯电阻、独立电源灯与并联负载对照](../../../src/tests/verification/pin.test.mjs)。

报告的 `caseVersion` 和 `policy` 标出本次用例版本和判定范围。v2 省略策略或指定 `explicit` 均只判声明项，其他策略会被拒绝。零次读取只证明该时间段内无新增读取。验证故障保护时还应明确写出故障触发和预期响应。v1 省略 `policy` 或使用 `legacy-v1` 时沿用[旧版温湿度用例的防漏检条件](../../../src/verification/legacy-v1.mjs)，也可明确指定 `explicit`。用例摘要锁定所提交的完整规则。

## 执行与其他判据

- [命令行](../cli/README.md)的 run 只执行激励。[验收器](../../../src/verification/index.mjs)在运行前复制用例，交给同一执行器，随后对实测样本做[独立判定](../../../src/verification/evaluate.mjs)。每步 us 是正整数微秒增量，采样时间为各步之和。步骤索引从 0 起。
- [按键用例](../../../src/examples/verification/button.case.json)展示 port 和 current。port 按主控 UID 和端子编号检查数字电平。current 保留旧版按器件 UID 查询 LED 电流的语义，单位 mA，min 和 max 为开区间，equals 精确相等。浮空端口、无支路压降观测和缺少样本无法提供有效证据。
- [温控用例](../../../src/examples/verification/thermal.case.json)和[断线用例](../../../src/examples/verification/faults.case.json)展示 reads、interrupts。按相邻观测计算新增次数，min、max 包含端点。只看到零次读取无法证明故障保护有效，同时要求通信异常和输出响应。可作为通信错误证据的中断由受信装配器按引擎选择，按主控 UID 记录在报告的 `errorInterrupts`。F103 的 I²C1 错误中断为 32，普通事件中断 31 不能代替它。复判故障时向 `evaluate(caseData, report.evidence, report)` 传入这份声明。
- [F429 混编用例](../../../src/examples/f429/course.case.json)增加 register 和 memory。前者给寄存器 name，后者给十进制 address 和 bytes（1、2 或 4），以小端无符号值判定，仅允许主 SRAM。每步至多 64 个内存位置。两种判据可用 equals 或含端点的 min、max。-5 表示 SVC，-1 表示 SysTick，仍按相邻样本计数增量。未实现的计数、寄存器和缺少的数据无法通过。
- [双屏验收](../../../src/examples/display/verify.json)使用 `kind: "display"`，按屏幕 UID 核对 `field`。用 `pixel` 和零基 `x,y` 检查亮点，用 `line` 和零基 `row` 检查含空格的完整字符行。用 `on` 和 `backlight` 分别检查开屏和背光。均用 `equals`，字符行取字符串，其余取布尔值。坐标以模型左上角为原点，窗口旋转不影响判据。缺失、重复或损坏的帧不能作为通过证据。详见[复现步骤](../../../src/examples/display/README.md#自动验收屏幕)。
- [温度与回环](../../../src/examples/f429/devices/loopback.case.json)使用 uart 的 equals 精确核对当前会话累计发送文本。截断时保持未验证，不可用发送端文本证明接收成功。应另验 USART1.rxBytes、IRQ 或 SRAM。片内 temperatureC 是输入，观测时应另查转换完成、原始码与输出。外接传感器使用既有的 temperature、humidity 和 reads。
- verify 输出 pass、fail、unverified，退出码分别为 0、1、2。参数和用例格式错误也返回 1，带有 error 诊断。未确认停机、时钟未达目标、缺资源、记录不完整或电路仍有未建模项均不能通过。运行失败时 stopped 为 false 表示报告没有完整停机证据。
- 输入摘要对 JSON 按键名排序后计算，数组顺序有意义。每次运行生成唯一 runId。报告保留电路、用例和资源清单摘要、引擎能力、求解器及模型版本、原始样本、各项判据与 firstDifference。指定 --out 时新建目录写入 report.json，拒绝覆盖已有目录。报告含固件输出，仅留在本地。复验先对照输入摘要，再比较采样时刻与实际偏差。

```bash
node --test --test-isolation=none tests/verification/*.test.mjs
```

所有结果限于所用模型和时钟精度。原生 ERC、真实接口和样机测试另行留证。
