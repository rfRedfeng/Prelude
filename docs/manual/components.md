# 动手接入器件与引擎

下面两个例程与本手册一起维护。用 Node.js 24.14+ 的 24.x，从仓库根目录执行。它们在本进程新建注册环境，不修改正在使用的插件或任何工程。

## 登记一个 I²C 温度传感器

在 [SDK 示例](https://github.com/rfRedfeng/Prelude/blob/main/src/sensor-sdk/examples/i2c.json)上派生一颗实验器件，保留 SDA、SCL、VDD、GND 和温度输入，把七位地址改为 `0x49`。旧地址 `0x48` 应被忽略。读寄存器 0 时，模型将摄氏温度乘以 100，按有符号 16 位大端序回复。30.50 °C 对应 `0x0B EA`，22.50 °C 对应 `0x08 CA`。

```bash
node docs/manual/examples/sensor.mjs
```

<<< ./examples/sensor.mjs{js}

这个例程验证请求与应答、错误地址、输入范围和两实例隔离。要让真实固件从导线上读到数据，还要让驱动对供电和总线电平作出响应。

1. 参考 [BH1750 驱动](https://github.com/rfRedfeng/Prelude/blob/main/src/core/devices/bh1750.ts)，在 `src/core/devices/` 实现模型定义、地址选择、逐实例状态和等待时间。用真实规格书定义允许的读写命令。
2. 在 `catalogue.ts` 的 `i2cSensors` 登记。通过 `node src/cli/cosim.mjs capabilities` 核对可用模型。SDK 中的 `kit.register` 仅对刚创建的实验环境生效。
3. 在[图页适配层](developer.md#从原图接入商城器件)登记器件符号、脚号和选用条件。给最小电路接好上拉，使用固件实读测量值，再断开该器件的 SDA。应当能从总线应答或程序输出辨认异常。

## 为同一主控加一个可选引擎

示例为 STM32F103C8 增加一个带启动记录的后端。它复用现有 F103 的执行器和镜像校验，保留默认后端。`targets.start` 最后一个参数选择本次实例使用的引擎。去掉该参数可复测默认路径。

```bash
node docs/manual/examples/engine.mjs
```

<<< ./examples/engine.mjs{js}

无本地资源时，例程检查注册、错误目标和缺少引擎时的拒绝逻辑。若已按[构建说明](https://github.com/rfRedfeng/Prelude/blob/main/src/README.md)备好与摘要清单匹配的 F103 调试引擎，执行下一条。看到「已执行一个周期」才说明引擎实际启动并运行了指令。其他版本的 Wasm 会被摘要校验拦住。

```bash
node docs/manual/examples/engine.mjs src/lab/debug-engines/stm32f103.wasm
```

### 换成自己的执行器

在 `boot` 内创建实现 [TimedChip](https://github.com/rfRedfeng/Prelude/blob/main/src/kernel/port.ts) 的实例。`run` 接受绝对截止周期，`pad` 返回引脚驱动状态，`receive` 接收本次网络求解的电平和电压。需要收尾时调用 `free`。每颗主控独立持有状态，调试读取不能推进时钟。

在 `EnginePackage` 中声明实际支持的目标、能力、限制、计时方式和资源。只通过注入的读接口加载已声明的逻辑文件名。新型号用 `installProcessor` 一起登记器件、目标及默认后端，已有型号的可选后端才用 `installBackend`。正式接入需同步 [CLI 装配器](https://github.com/rfRedfeng/Prelude/blob/main/src/cli/assembly.mjs)和图页装配、资源来源及许可。图纸不能直接指定可执行模块。

## 把实验接入 CI

1. 在 `src/examples/<系列>/<实验>/` 提交源码、`build.sh`、`circuit.json`、`check.case.json` 和 `acceptance.json`。参考[外部中断登记](https://github.com/rfRedfeng/Prelude/blob/main/src/examples/f429/generator/acceptance.json)。
2. 从仓库根运行 `bash tools/check.sh`，再按[验收指南](https://github.com/rfRedfeng/Prelude/blob/main/docs/validation/acceptance.md)准备 Arm GCC 与 Rust 并执行 `bash tools/accept.sh`。每次只断开一个信号端子，保持原固件和判据。
3. 在 PR 的 **Firmware and sensors** 报告中，确认本次固件、引擎、器件都出现。整仓 `ok` 应为真，`missing` 应为空。正常步骤须通过，故障对照须在指定时刻和位置失败且 `controls[].ok` 为真。缺资源无法算通过。
4. 在客户端对照一次正常、故障和恢复，另验停止释放、同图双实例与重开。提交时分开写自动化结果、客户端环境和未验证范围。
