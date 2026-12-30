# STM32 选型与固件

插件支持下表中的 LQFP 实体封装。原图转换、手动绑定和独立求解都使用同一份组件登记。器件库中的两款示例模块仍保留原来的脚序，不计入实体型号。V1.0.0 已包含 F407 和 F429 所需的 F4 引擎。

## 第一次使用

1. 在普通原理图中放置主控。起步可选 STM32F103C8T6（C8734）。按封装接好供电和启动脚。对这款主控，VBAT、NRST、VDDA、各 VDD 直接接 3V3，VSSA、各 VSS 和 BOOT0 接地。这是仿真模型的接线约定。
2. 从 PA5 串接 330 Ω 电阻到 LED 阳极，阴极接地。按[原图转换步骤](./conversion.md)打开绑定面板，核对位号、完整型号和脚号。换封装后按 GPIO 名找脚，例如 PA5 在 F103C8 上是 15 脚，在 F103RE 上是 21 脚。
3. 双击仿真页上对应的主控，加载按该型号链接的[主 Flash BIN 或 Intel HEX](firmware.md)。起址为 `0x08000000`，首字为主 SRAM 内 8 字节对齐的栈顶，复位向量指向镜像内 Thumb 代码。文件本身无法证明目标型号。多颗主控分别绑定。
4. 用开启 GPIOA 时钟、把 PA5 配成推挽输出高电平的程序启动。观察 PA5、LED 和串联电阻的读数。去掉支路后应仍能观察引脚，但不再有该灯的支路电流。

## 支持范围

- F103 按 HSI 8 MHz 运行，覆盖 GPIO、I²C1 标准模式、部分中断和 SysTick。使用外部时钟或完整 PLL 启动流程的工程应先调整启动代码。
- F407、F429 共享 Cortex-M4 整数教学模型，覆盖已建模的 GPIO、时钟、定时器和调试等功能。HSE 按 25 MHz 建模，PLL 输出上限分别为 168、180 MHz。采用软浮点编译，不使用 CCM、FPU 和 DMA。
- 本表给出模型接受的镜像与连续主 SRAM 大小。接入一个封装不会增加新的指令或外设行为。按功能计时，不能用于证明真机时序、模拟精度或整机合规。
- 料号、制造商型号、封装或脚名冲突时请核对数据手册。C2685653 的一个库符号把第 20、21 脚标为 `VRER-`、`VREFVREF+`，会停止自动绑定。请核对 VREF−、VREF+ 后再手动映射。NC 保持悬空。多单元图符需要宿主提供一颗芯片的完整脚表，当前不会跨实例拼接缺脚。

## 实体封装表

<!-- stm32:start -->
| 型号 | 立创料号 | 封装 | Flash (KiB) | 主 SRAM (KiB) |
| --- | --- | --- | ---: | ---: |
| STM32F103C8T6 | C8734 | LQFP48 | 64 | 20 |
| STM32F103CBT6 | C8304 | LQFP48 | 128 | 20 |
| STM32F103R8T6 | C46034 | LQFP64 | 64 | 20 |
| STM32F103RBT6 | C8735 | LQFP64 | 128 | 20 |
| STM32F103RCT6 | C8323 | LQFP64 | 256 | 48 |
| STM32F103RDT6 | C88435 | LQFP64 | 384 | 64 |
| STM32F103RET6 | C8322 | LQFP64 | 512 | 64 |
| STM32F103V8T6 | C2685653 | LQFP100 | 64 | 20 |
| STM32F103VBT6 | C8314 | LQFP100 | 128 | 20 |
| STM32F103VCT6 | C8313 | LQFP100 | 256 | 48 |
| STM32F103VDT6 | C41527 | LQFP100 | 384 | 64 |
| STM32F103VET6 | C8308 | LQFP100 | 512 | 64 |
| STM32F103ZCT6 | C88442 | LQFP144 | 256 | 48 |
| STM32F103ZDT6 | C8302 | LQFP144 | 384 | 64 |
| STM32F103ZET6 | C8287 | LQFP144 | 512 | 64 |
| STM32F407IET6 | C96313 | LQFP176 | 512 | 128 |
| STM32F407IGT6 | C33993 | LQFP176 | 1024 | 128 |
| STM32F407VET6 | C28730 | LQFP100 | 512 | 128 |
| STM32F407VGT6 | C12345 | LQFP100 | 1024 | 128 |
| STM32F407ZET6 | C36869 | LQFP144 | 512 | 128 |
| STM32F407ZGT6 | C19156 | LQFP144 | 1024 | 128 |
| STM32F429IET6 | C95449 | LQFP176 | 512 | 192 |
| STM32F429IGT6 | C54328 | LQFP176 | 1024 | 192 |
| STM32F429IIT6 | C75389 | LQFP176 | 2048 | 192 |
| STM32F429VET6 | C95447 | LQFP100 | 512 | 192 |
| STM32F429VGT6 | C95448 | LQFP100 | 1024 | 192 |
| STM32F429VIT6 | C92002 | LQFP100 | 2048 | 192 |
| STM32F429ZET6 | C84456 | LQFP144 | 512 | 192 |
| STM32F429ZGT6 | C46525 | LQFP144 | 1024 | 192 |
| STM32F429ZIT6 | C84808 | LQFP144 | 2048 | 192 |
<!-- stm32:end -->

容量和封装参照 ST 数据手册 [F103x8/B](https://www.st.com/resource/en/datasheet/stm32f103vb.pdf)、[F103xC/D/E](https://www.st.com/resource/en/datasheet/stm32f103ze.pdf)、[F407](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) 和 [F429](https://www.st.com/resource/en/datasheet/stm32f429zi.pdf)。独立调用时用 `node cli/cosim.mjs capabilities` 查询具体构建的模型 ID、固件目标、引擎、资源和限制。
