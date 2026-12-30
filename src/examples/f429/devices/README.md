# F429 外设实验

这里有两份可改动的裸机 C 固件，分别验证[串口回环与温度采样](lesson.c)和[计时、按键与看门狗](time.c)。它们共用[寄存器与日历初始化](board.h)，使用 HSI 16 MHz 和标称 LSE 32768 Hz。激励、验收条件与芯片模型分开。换接线或换温度时使用同一个 BIN，可以检查变化来自哪一环。

## 从源码运行

在仓库的 `src/` 目录执行。需要 Node.js 24.14 或更新的 24.x、Arm GNU 工具链。首次运行缺少 Wasm 时，[构建脚本](build.sh)调用[CPU 构建程序](../../../kernel/stm32f4/cpu/README.md)。本地生成文件都在 `lab/stm32-f4/`。脚本保留[公共底板](../circuit.json)，复制一份把 PA10 接到 PA9 的 TX 网上。

```bash
bash examples/f429/devices/build.sh
lab=lab/stm32-f4
verify_f429_devices() {
    node cli/cosim.mjs verify --resources "$lab" --assets "$lab/$1.assets.json" \
        --circuit "$2" --case "examples/f429/devices/$3.case.json" > "$lab/devices.$3.report.json" || return
    node -e 'const r=require("./"+process.argv[1]); console.log(process.argv[1], r.status, r.firstDifference)' \
        "$lab/devices.$3.report.json"
}
verify_f429_devices devices "$lab/devices.circuit.json" loopback
verify_f429_devices devices "$lab/devices.circuit.json" warm
verify_f429_devices devices examples/f429/circuit.json open
verify_f429_devices devices "$lab/devices.circuit.json" watchdog
verify_f429_devices clock-led examples/f429/circuit.json timeout
verify_f429_devices clock-led examples/f429/circuit.json feed
node --test --test-isolation=none tests/f429/devices*.test.mjs
```

六个场景都应显示 `pass`。报告内的 `firstDifference` 指向首处差异，`evidence.samples` 保存各采样时刻的串口输出、寄存器、指定内存和支路电流。把第一条回环命令的电路改回 `examples/f429/circuit.json` 再运行，预期验收失败，发送文本仍对，接收字节数降至 0。这样可排除“本地打印过就算连通”的误判。

## 读懂结果

| 课程与用例 | 操作及可复核证据 |
| --- | --- |
| T09、T17 [回环](loopback.case.json)和[升温](warm.case.json) | PA9 和 PA10 设为 AF7，USART1 的 BRR 为 139，约 115108 bit/s。25 °C 产生 ADC 原始码 943，45 °C 产生 1005。ADC 中断读取 DR，程序按毫伏取整，依次输出 `T=25.0C` 或 `T=45.0C`。串口中断把接收值写入 SRAM。从 0x2000000C 起每隔 4 字节存 1 个字符。在 0x20000014 可读到十位字符。 |
| T09 [断线](open.case.json) | 回到原板，PA9 和 PA10 分网。TX 完成 7 字节，RX 中断、接收计数和缓冲区计数均为 0。[独立测试](../../../tests/f429/devices.test.mjs)另接 10 kΩ 上拉，用求解电压解码两帧，分别验证跳线接通和断开的结果。 |
| T15、T16 [双路 PWM](loopback.case.json) | TIM3 输入 16 MHz，PSC=15、ARR=99，周期 100 µs。PB0 复用 AF2 的 CH3，CCR3=50，高电平 50 µs。PB1 使用 CH4，CCR4=25，高电平 25 µs。低电平点灯，对应点灯时间分别是 50、75 µs。第 10 次更新后停止。[固件测试](../../../tests/f429/devices-firmware.test.mjs)按引脚电压越过 1.65 V 的边沿测量，跳过启动前已拉高的首个脉冲。 |
| T13、T14 [跨复位日历](watchdog.case.json) | LSE 分频为 128 × 256，日历设在 2024-02-28 23:59:59。备份标记为 0xCAFE。看门狗从固件启动后开始计时，第二次启动根据 RCC_CSR.IWDGRSTF 读取备份标记和 RTC。3.01 s 时，TR=0x000002、DR=0x248229，日期中的星期四占用第 15～13 位。 |
| T13～T15 [不喂狗](timeout.case.json)和[喂一次](feed.case.json) | SysTick 每毫秒中断，累计 500 次翻转 PB1。TIM3 以 PSC=1599、ARR=4999 每半秒翻转 PB0。UART 每半秒打印时分秒。两灯导通时各约 2.36 mA。SW0 松开，3.1 s 前完成一次复位。按住 SW0 从 0.990 至 1.010 s，固件在第 1000 次 SysTick 检测 PA0 并喂一次狗。3.1 s 时仍在运行，4.1 s 前才复位。 |

## 校验边界

[外设装配器](../../../kernel/stm32f4/devices.ts)为每颗芯片建立独立实例。外设按模拟时间推进，频率来自 RCC。下列约束适用于这些练习。

- USART1 仅支持 PA9、PA10 的 8N1，OVER8=0，接收按位中心取样。无完整多数表决、时钟抖动、流控、DMA 或传输中变频。CLI 的 UART 文本记录发送端，确认接线需同时看 RX 和接收内存。回环直接合并两条网线，未建立 USB 转串口器件或实体跳线帽。
- TIM3 支持内部时钟向上计数、更新中断、CH3/4 的 PWM1 与 PWM2。未覆盖捕获、中心对齐和编码器。GPIO 复用错误不会凭 CCR 值直接生成预期引脚波形。
- IWDG 按标称 32 kHz LSI、分频 32、重装 2999 计算 3 s。写 PR 和 RLR 的同步延迟与频漂省略。RTC 使用 LSE、24 小时制和 BCD，测试仅验证看门狗复位保留备份域、BDRST 清空和独立实例隔离。断电电池切换、闹钟及校准未建模。
- ADC1 仅支持内部通道 18 的 12 位单次软件触发。TSVREFE 开启后等待 10 µs，片内温度采样也至少 10 µs。本例用 480 周期、8 MHz ADC 时钟，连转换共 61.5 µs。模型使用 25 °C 时 760 mV、每度 2.5 mV 的标称曲线和四舍五入量化。模型输入 temperatureC 范围 −40 到 85 °C，默认 25 °C。VBATE 优先选择 VBAT/4，默认 VBAT 和 VREF+ 各 3.3 V，外设单测可另设。未读取芯片出厂校准、噪声或热传导。
- CPU 按功能级整数指令推进。这里测得的边沿间隔只用于模拟结果自检，不能据此保证硬件时序、整套 Keil 工程兼容性或实物可靠性。

## 依据

寄存器地址和 IRQ 编号参照 [ST STM32F429xx CMSIS 头文件](https://github.com/STMicroelectronics/cmsis-device-f4/blob/master/Include/stm32f429xx.h)。定时器、USART、看门狗、RTC 的配置顺序以及 ADC1_IN18 的选择与优先级见 [ST RM0090 参考手册](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)。温度传感器参数与 VBAT 分压见 [ST DS9405 表 81、83](https://www.st.com/resource/en/datasheet/stm32f429ig.pdf#page=164)。
