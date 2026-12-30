# STM32F103C8T6 硬件 I²C1、GPIO 与中断

Prelude V1.0.0 内置 STM32CubeF1 中断温控示例。使用内置示例无需编译器和服务。实际运行由「Prelude → 运行 → 开始」触发。

## 在插件中使用

- 已有配对温控灯图可停机后双击主控，选「更换主控 / 引脚」，选择「STM32F103C8 · 虚拟转接」。原 C3 温控灯图的 3V3、EN、GND、EP 分别映射 VDD、NRST、GND、EP。原 IO5、IO6、IO7 分别接 PB7、PB6、PA5。外部电路和仪器不变。虚拟转接假定板上启动条件满足，不能推断实际可换焊。
- 实际图选 STM32F103C8T6 的 LQFP48 模型。按[目标定义](../target.ts)核对物理脚号和电源。首版要求 VBAT、NRST、VDDA 和各 VDD 接 3.3 V，VSSA、各 VSS 和 BOOT0 接地。自动匹配要求符号脚名与模型一致，名称或封装有差异时手工映射。
- 默认 PB6（42 脚）为 SCL，PB7（43 脚）为 SDA，各接 10 kΩ 上拉。传感器地址 0x44，PA5（15 脚）串 330 Ω 接 LED。停机后双击主控，导入从 `0x08000000` 开始、包含向量表的温控灯主 Flash BIN 或 Intel HEX。通过 ERC 后启动。30 °C 点亮，28 °C 熄灭，29 °C 保持上次状态。通信错误或 CRC 不符时示例关灯。
- 另有重映射固件 hal-remap.bin，改用 PB8（45 脚）和 PB9（46 脚）。必须相应改接 SCL 与 SDA。只换固件不会自动重接线路。

## 内核与电路的唯一交互路径

1. [Cortex-M3](cpu.rs)从复位向量执行固件。MMIO 访问触发停点。[片上模型](chip.ts)处理 GPIO、AFIO、RCC 子集、SysTick 和中断。IRQ 31、32 分别进入事件与错误向量。进出中断的堆栈操作由 CPU 核完成。HAL 的回调与 RAM 由固件自身维护。
2. [寄存器到引脚](pins.ts)把 CRL/CRH、ODR、BSRR、BRR 与 MAPR 转成引脚状态。[I²C1 控制器](i2c.ts)使用同一组引脚。开漏输出只拉低或释放，ACK、输入数据、时钟拉伸都来自 IDR。输出锁存值不代表线上电平。控制器内部没有外部器件名单。
3. [PinPort](../../port.ts)只交付驱动、上下拉、阻抗和输入采样。[PinChannel](../../../extension/src/signals/pin-channel.ts)把引脚映射到网表节点。求解后输出端电压与有符号电流，正值表示设备向网络供电。外部器件报告中的“端子 → VSS”以灌入为正，浮空时不伪造电流。ESP 直接读已有引脚状态，不增加寄存器翻译。
4. 外部应答器可以通过 [createTimedRuntime](../../../extension/src/timed-runtime.ts) 的 pinDevices 参数接入已有网络。每个设备提供独立的 uid、ref、本地端子到网络的映射和 port。receive 只读本实例各端电平、电压、电源电压和当前时刻。引脚驱动变化时返回 true，宿主在同一时刻重算。可选 next 使用绝对调度拍数。外部代码不保留宿主复用的 Map，停止时由 stop 释放。此入口面向受信开发模块，不执行图纸脚本。
5. [对端测试](acceptance.test.mjs)用端子 81、37 的独立接收器演示接入。移除传感器和分析仪，用另一份固件向 0x52 发送 A5 19。接收器只观察边沿并开漏应答。地址改成 0x53 后不应答，错误中断触发。同一内核没有额外添加识别器件的代码。

## 复现

开发环境使用 Python 3、Bash、curl、Node 24、Rust 1.101.0 与 wasm32-unknown-unknown、Arm GNU 13.2.1。浏览器验证另需 Playwright Chromium 与扩展的 esbuild。仓库根运行以下命令。

```sh
bash kernel/stm32f1/hal/build.sh
node kernel/stm32f1/hal/acceptance.test.mjs
bash kernel/stm32f1/build.sh
python3 kernel/stm32f1/browser-check.py --hal
extension/node_modules/.bin/tsc -p kernel/tsconfig.json
```

[源码准备](sources.py)把版本和 SHA-256 固定在开发脚本中。离线构建可预置 lab/stm32-f1/hal 下的 core.tgz、driver.tgz、device.tgz 和 cmsis.tgz。仅在缺少归档时下载。[构建脚本](build-core.py)只从 [STM32F1-emulator 固定版本](https://github.com/danish9661/STM32F1-emulator/tree/1ac029b74482a3dd74ccddd6b42fd2a18dc96741/src/cpu)取指令核及内存实现，禁用跨指令融合，完全绕过上游板卡、外设队列和 RAM 补丁。

[应用源码](main.c)调用官方 [HAL I²C 驱动 v1.1.10](https://github.com/STMicroelectronics/stm32f1xx-hal-driver/blob/v1.1.10/Src/stm32f1xx_hal_i2c.c)，采用 [ST CMSIS Device F1 v4.3.5](https://github.com/STMicroelectronics/cmsis-device-f1/tree/v4.3.5) 启动文件与 [Arm CMSIS 5.9.0](https://github.com/ARM-software/CMSIS_5/tree/5.9.0) 头文件。HAL 源码未改。寄存器与脚位依据 [RM0008](https://www.st.com/resource/en/reference_manual/rm0008-stm32f101xx-stm32f102xx-stm32f103xx-and-stm32f107xx-reference-manual-stmicroelectronics.pdf) 和 [ST 数据手册](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf)。

[成包配置](../../../extension/config/runtime.ts)校验内核、默认固件和许可。独立包使用内置 F103 引擎。重映射、独立对端固件仅留在实验目录。测试包已通过[模拟宿主](../../../extension/build/tests/package.test.mjs)换绑、导入、错镜像拒绝、「Prelude → 运行 → 开始」与原生灯电流检查。F103 基准型号已在 Windows 专业版运行独立时钟五步温控，其他型号见[型号清单](../../../../docs/manual/stm32.md)。顶部原生运行另验。另见[供电、向量和取指检查](../../../tests/stm32/README.md)。

## 验收边界

默认和重映射两组均核对独立电压解码、末字节 NACK、时钟拉伸和温度回差。默认引脚另验 HAL 错误中断。低电平拉伸期间主控释放 SCL，主控该脚电流为零，对端灌电流约 0.329 mA。对照故障覆盖地址错误、断线、反接、映射不符、0 Ω 和开关串联、SDA 过大电容。电流来自通用节点模型，未按实物标定。

当前验证范围为 HSI 8 MHz、APB 不分频、I²C1 标准模式、单主机 7 位寻址、此次中断收发序列。每条指令一拍，不能据此保证硬实时。没有验证任意 CubeMX 项目、PLL、DMA、多主机仲裁、快速模式、全部短帧收发、重复起始或嵌套抢占。NVIC 实现使能、屏蔽和有限优先次序，未完整模拟优先级分组。其他片上外设和电源复位动态不在本轮覆盖范围。
