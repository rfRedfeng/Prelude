# STM32F429 本地调试夹具

在嘉立创 EDA 的单页普通原理图中双击主控，打开固件面板。**「调试」和「引脚」「固件日志」「操作」共用同一张图、同一份固件和同一个仿真时钟。** 本节针对已启用 F429 的[插件联测版](../../tests/f429/plugin.md)。普通构建和其他主控不会显示这组调试操作。

## 在插件里做第一次实验

1. 准备一张只有一颗 STM32F429IGT6 的普通原理图，核对[供电和封装](../../../docs/manual/stm32.md)。从 3V3 引出两条支路，各经 510 Ω 和一只 LED，阴极分别接 PB0、PB1。图上位号可自定。
2. 先按下文构建本地调试固件。停机后双击主控，手动导入 `lab/stm32-f4/normal.bin`。下列练习程序不随插件分发。
3. 打开「调试」，点「从复位入口调试」。当前图页从 0 µs 暂停。点「执行一条指令」，看 PC 和寄存器值。黄色表示相对上次显示有变化。原来的时间采样按钮仍在底部。
4. 在 `normal.nm` 中查找 `sum_written`，输入对应的 PC 地址，点「运行到此」。主 SRAM 首地址填 `0x20000040`，点「读取」，低地址一侧应为 `2E 00 00 00`，即 46。改看 `0x20002000`，分别运行到「最大值写回」和「C 函数返回」，比较数字与字符串。
5. 运行到「双灯切换」，逐步检查 GPIOB.ODR 的两次写入。先筛选 PB1，看驱动、端口电压和电流方向。用「＋ 监视器件」选当前图上 PB1 支路的灯，再选串联电阻。把灯的监视量设为电流，电阻设为功率。两者与 PB1 对到同一条指令，位号取自当前图纸。「片内外设」可切换寄存器组。停在「执行 SVC 前」再走一步，异常号变为 11，SP 减少 32 字节。再走一步核对返回的 PC、SP 和线程模式。
6. 点「结束调试」保留固件。也可以用原来的「Prelude → 运行 → 开始」和暂停，在暂停时切到「调试」执行指令，再从「Prelude → 运行」继续或停止。需要观察图上仪器时从联算控制条开始。改接线前先停止，重新运行时读取当前接线。

输入同次构建的映射文件中的偶数 PC 地址，每次最多向前推进 1000 步，到达后停在执行该地址之前。已经经过的停点需要重新启动。WFI 等待时可能只推进时钟。调试不会读外设寄存器来填充 SRAM 窗口。

## 四次对照

先预测 PB1 拉低后灯是否一定会亮。使用相同的两路低有效接线，逐项改变一个条件。断线时请在图页副本中操作，核对编辑器的电气检查并按实际情况修复。下表中的 D1 表示 PB1 对应的灯。模拟宿主夹具中的位号为 D3。

| 操作 | 先看什么 | 40 µs 实测 |
| --- | --- | --- |
| 正常接线 | 先运行到“最大值写回”，再运行到“C 字符串返回” | 0x20002000 先存 91，后被字符串覆盖。PB1 约 0.071 V，D1 约 2.364 mA |
| D1 阴极断线 | 比较 PB1 驱动与 D1 电流 | 驱动依然拉低，支路电流接近零，首先不满足的是 D1 电流 |
| 导入 `one-output.bin` | 先查 GPIOB.MODER，再看驱动与电流 | ODR 仍为 1，MODER 为 0x281，正确值为 0x285。PB1 高阻 |
| 导入 `corrupt.bin` | 比较字符串、R4 和两灯 | R4 从 0x13579BDF 变为 0，D1 电流仍正常。结果正确也可能违反调用约定 |

上表由仓库自编[汇编](../../experiments/stm32-families/course/steps.S)和 [C 函数](../../experiments/stm32-families/course/functions.c)产生。数值随固件、模型和负载变化。课程程序从主 Flash 启动，采用软浮点构建。原始 BIN 缺少型号和源码位置信息。

## 为开发和 AI 准备同一组验收

已使用联测版内置示例的学生无需另外构建。下列命令用于重建测试和给 CLI、MCP 准备固件。使用 Node.js 24.14+、Python 3、Bash、Rust 的 `wasm32-unknown-unknown` 目标和 Arm GNU 工具链（gcc、objcopy、objdump、nm）。可以指定 `RUSTC` 和 `CROSS_COMPILE`。首次准备需要 curl，归档存在时只核验摘要。

```bash
python3 kernel/stm32f1/hal/sources.py --core-only
bash tests/f429/check.sh
```

在[电路文件](circuit.json)的副本中找到 D1 的 K 端，把 `"LIGHT1"` 改成 `null` 即可重放断线。CLI 和插件共用[调试调度](../../core/runtime/debug.ts)。自动验收无需启动插件。

```bash
lab=lab/stm32-f4
node cli/cosim.mjs verify --resources "$lab" --assets "$lab/normal.assets.json" \
  --circuit examples/f429/circuit.json --case examples/f429/course.case.json
```

替换为 `one-output.assets.json` 或 `corrupt.assets.json`，应返回退出码 1。检查 `firstDifference` 和 `evidence.samples`。修改测试副本中的一个端子后，把 `--circuit` 指向副本，保持固件与判据不变。[完整的复测测试](../../tests/f429/assembly.test.mjs)同时验证了 CLI 和Prelude MCP 的原始证据。

## 把实验换成自己的电路

[底板文件](circuit.json)使用普通 CircuitIR。U1 是 F429IGT6，PB0 和 PB1 分别接 D0、D1 的阴极，两个电阻各 510 Ω。SW2 把 PH2 接地，SW0 把 PA0 接到 3V3。PA9、PA10 默认分开。灯号仅用于本示例，未假定具体板卡的 DS0 或 DS1 丝印。接入其他板时保留芯片，直接编辑器件、端子和网络。

| 想验证的功能 | 在底板上改什么 | 复现步骤 |
| --- | --- | --- |
| 按键、上升沿、时钟与节拍 | 保持接线，改变固件的 EXTI2 来源 | [PH2 与 PB2](io/README.md) |
| USART1、ADC1、PWM | 将 PA10 接到 PA9 的网络，再拔掉这根跳线 | [串口回环与片内温度](devices/README.md) |
| 看门狗、RTC、TIM3 | 保持初始接线，改变 SW0 闭合时间 | [喂狗与超时](devices/README.md) |
| 外接温湿度传感器 | 把已有 SHT31 和两只上拉电阻接到 PB6、PB7 | [外部传感器装配](sensor/README.md) |

## 给 AI 的复测流程

启动 `node tools/cosim-mcp/server.mjs --resources lab/stm32-f4`。在同一 stdio 连接中使用以下工具。传入 JSON 对象，资源文件仍留在宿主批准的目录。

1. `cosim_capabilities` 核对 `stm32f429ig` 和 `stm32f4.course`。用 `cosim_validate` 检查电路和资源。预检无法证明程序正确。
2. 给 `cosim_verify` 传入 `circuit`、`assets` 和 [case](course.case.json)，保存返回的 `runId`，检查 `status`、`stopped` 和 `firstDifference`。
3. 用 `cosim_report` 读取原始观测。先对照 GPIOB 模式、驱动、网络电压和电流，再提出检查建议。未取得观测时保持未验证。
4. 修复一个端子或仅替换 U1 的镜像，再次调用 `cosim_verify`，加入 `previousRunId`。检查前后的用例摘要及 `comparison.change`。多处修改应另起运行。进程退出前保存所需报告，勿把学生固件或私人图纸加入公开仓库。

[STM32 型号与范围](../../../docs/manual/stm32.md) · [联测包](../../tests/f429/plugin.md)
