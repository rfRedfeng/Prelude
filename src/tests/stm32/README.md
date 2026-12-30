# STM32F103C8T6 固件回归

在仓库的 `src/` 目录按[资源准备说明](../../README.md#固件与模型)准备按键、温控、重映射及独立从机固件和两种 Wasm。以下脚本使用 Bash、Node.js 24.14 及项目里的真实编译产物，不下载文件或启动嘉立创客户端。

```bash
bash tests/stm32/check.sh
```

没有准备产物时退出码为 2。设置 `COSIM_EEXT` 为本次候选包的绝对路径，可追加 [4 项安装包验证](../lceda/package.test.mjs)，这一步还需安装插件开发依赖。未指定文件则明确提示未检查包。对照构建、真实 Windows 操作、上板复核分别记录。

| 层级 | 主要检查 |
| --- | --- |
| [GPIO 后端](../../kernel/stm32f1/acceptance.test.mjs) | PA0 按键、PA5 负载、软件 I²C、电容与开关、错接、实例隔离及不支持的外设 |
| [HAL 后端](../../kernel/stm32f1/hal/acceptance.test.mjs) | PB6/PB7 默认与 PB8/PB9 重映射、错误中断、断线恢复、时钟拉伸、外部应答器 |
| [坏固件与供电](firmware.test.mjs) | 11 个必接端子逐个断开、初始栈和复位入口、指令截断、实际使用的中断向量、不支持的寄存器和 MCP 复测 |
| [会话](../runtime/session.test.mjs)、[观测](../measurement/replay.test.mjs)、[判据](../verification/scenarios.test.mjs) | 检查会话隔离、事件和时间、传感器读取增量、故障保护、停机释放 |
| [插件回放](../lceda/runtime.test.mjs)及[三入口对照](../parity/entries.test.mjs) | 使用插件源码装配和真实 CLI、MCP 进程比较同条件的输入、观测、首个差异和结论 |

## 如何判断坏固件被正确处理

[回归用例](firmware.test.mjs)仅改临时副本，同时更新副本的固件摘要，避免损坏镜像被摘要检查提前截获。预检确认基本结构和资源。真正用到的中断向量在进入异常处理程序前检查，未触发的向量没有验证证据。

- 先运行有效温控固件，再分别破坏 SysTick、I²C1 事件和 I²C1 错误向量。前两种用正常读温，第三种用断开 SDA 的用例触发。清除 Thumb 位、清空入口或将入口移出镜像均应返回 `unverified`。依据 [ST PM0056 §2.3.4](https://www.st.com/resource/en/programming_manual/cd00228163.pdf#page=35) 和 [§4.4.4](https://www.st.com/resource/en/programming_manual/cd00228163.pdf#page=133)，模型要求向量表按 0x200 对齐。本后端只支持已加载主 Flash 中的代码和向量，未模拟硬件的完整异常升级流程。
- 截断按键固件，只检查外接下拉能维持的低电平。HAL 后端在复位、异常入口以及 Wasm 执行片结束时检查指令范围。若程序计数器离开镜像，电平即使符合预期也不能通过。该检查无法证明任意程序都已正确执行。
- 改变按键固件的一处外设基址，让指令访问未建模的寄存器。Prelude MCP 应保留寄存器地址、程序计数器和未验证结果。用同一个进程恢复原固件后，复测应通过且仍能读取原失败报告。

当前支持范围见 [F103 HAL 边界](../../kernel/stm32f1/hal/README.md#验收边界)。本组回归覆盖功能计时，与 STM32F4、STM32C5、任意 CubeMX 工程及样机的验收分开。

## 课堂实验：按住 PA0，PC13 低电平点灯

这项实验单独运行。先按文首说明准备 HAL 的 Wasm、CMSIS 头文件及 Arm GNU 工具链，再在仓库的 `src/` 目录执行以下命令。

```bash
bash tests/stm32/pc13/check.sh
```

1. 对照[电路](pc13/circuit.json)和[固件源码](pc13/led.c)。PA0（LQFP48 第 10 脚）内部上拉，按下 SW1 后接地。PC13（第 2 脚，软件编号 45）配置为 2 MHz 开漏输出。3.3 V 经 R1、D1 接到 PC13，另用 R2（47 kΩ）把 PC13 上拉到 3.3 V。按下时固件把 PC13 拉低，松开时释放引脚。
2. [脚本](pc13/check.sh)在临时目录交叉编译固件，使用[固定资源摘要](pc13/assets.json)验证来源一致性。基线工具链为 GCC 13.2.1。若摘要不符，先核对工具链和输入文件。CLI 和 MCP 独立运行[同一组步骤](pc13/case.json)，[逐项比较证据](pc13/check.mjs)。
3. 对照下表读数。PC13 电流为负表示灌电流，其绝对值还包含 R2 的电流。检查脚本要求每个观测点的 PC13 电流绝对值低于 1 mA。

| 仿真时间 | 操作 | PA0 / PC13 | D1 电流 | PC13 电流 |
| --- | --- | --- | --- | --- |
| 40 µs | 松开，R1 为 2.2 kΩ | 高 / 高 | 0 | 0 |
| 80 µs | 按下 | 低 / 低 | 0.579 mA | −0.649 mA |
| 120 µs | 保持按下，模拟将 R1 改为 4.7 kΩ | 低 / 低 | 0.274 mA | −0.344 mA |
| 160 µs | 松开 | 高 / 高 | 0 | 0 |

最后脚本在内存里断开 SW1 与 KEY 的连接，再用 MCP 复测。预期出现 `fail`，第一个差异在 80 µs 的 KEY 网络，PA0 仍为高。只有这条反例也被识别，整项实验才通过。

供电参考 [ST DS5319 Rev 20 表 9](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=38)。[第 33 页脚注 5](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=33)说明 PC13 至 PC15 经过电流受限的电源开关（3 mA），输出速度不超过 2 MHz，负载不超过 30 pF，禁止用作电流源。此例只让 PC13 灌电流，开漏配置见 [ST 文档目录](https://www.st.com/en/microcontrollers-microprocessors/stm32f103/documentation.html)中 RM0008 的 GPIO 章节（第 161 页）。表中数据来自功能仿真，未验证实板寄生电容、上升沿、瞬态峰值、按键抖动或实际亮度，不能据此判定实物符合电气规格。
