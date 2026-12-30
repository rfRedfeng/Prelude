# 用两个真实 CubeMX 工程验证 STM32 接入

本目录验证上游 STM32 整机、Prelude 的时钟与引脚接口、固件及外接器件模型。测试执行编译后的 ARM 代码，从向量表启动。主机只给引脚和外部器件施加输入，不写 HAL 变量或 MCU 寄存器。这里的结果覆盖 F103C8 和 F411VE 两个具体目标。Windows 客户端、物理板卡、硬件 I²C 控制器和其他系列须分别验收。

## 固件与接线

| 镜像 | 来源 | 预期现象 |
|---|---|---|
| `stock.bin` | F103C8 原工程 Release | HSI 8 MHz，PC14 初始化为低，进入空循环。每过 10 ms，HAL 的 uwTick 增加 10 |
| `led.bin` | F103 增加 [GPIO 探针](probes/led.c) | PA0 接开关，PA5 跟随输入。两个实例分别施加相反电平，输出保持独立 |
| `uart.bin` | F103 增加 [串口探针](probes/uart.c) | USART1、PA9、115200 8N1。串口输出 `Prelude F103 UART1` 加回车换行。测试比对串口字节，未测位级波形 |
| `dma.bin` | F103 增加 [DMA 探针](probes/dma.c) | DMA1 通道 1 复制四个 SRAM 字，固件核对成功后 PC14 拉高，测试从调试接口复读两块内存 |
| `tim3.bin` | F103 增加 [定时器探针](probes/tim3.c) | PA6 输出 TIM3_CH1。稳定后周期 1000 µs，高电平 250 µs，容差 1 µs |
| `f411ve.bin` | F411VE 原应用、原启动代码、补充链接脚本 | HSI 16 MHz，PA0 高电平按下和低电平松开各保持 25 ms，PD12 → PD13 → PD14 → PD15 → PD12 与 PD14 同亮 → PD12 |
| `thermal.bin` | F103 增加 [温控程序](probes/thermal.c) 并复用 PA6 定时器配置 | SHT31 驱动 PA5 回差灯，OLED 显示小猫和温度，PA6 持续输出 PWM，USART1 报告温度、ACK 和故障 |

### 温控组合示例

1. 选择 `stm32f103c8`，加载 `thermal.bin`。共用 3.3 V 和 GND。PB6 接两颗器件的 SCL，PB7 接 SDA，两根线各通过 4.7 kΩ 电阻上拉到 3.3 V。SHT31 的 ADDR 接地，地址为 0x44。SSD1306 为 128×64，地址为 0x3C。
2. PA5 经限流电阻接 LED 阳极，阴极接地。示波器接 PA6。串口 TX 为 PA9，115200 8N1。PB6、PB7 用开漏 GPIO 实现软件 I²C，释放后读取 IDR。固件发送 0x2C10，等待传感器释放 SCL，校验温度和湿度两组 CRC，再把温度四舍五入至百分之一摄氏度。
3. 温度设为 30 °C，首次上电约 72 ms 仿真时间后查看完整画面。温度降到 29 °C 时 PA5 保持高电平，降到 28 °C 时灯灭，再升到 29 °C 仍灭。左上角温度覆盖第 0 页前 28 列的空白区。首次写入整幅小猫，后续只更新这 28 个字节。
4. 断开 OLED 的 SDA，串口显示 `OLED NACK`，灯继续响应温度。断开传感器 SDA，串口显示 `SHT31 NACK LED=OFF`，已连接的屏幕显示 `--.--`。重新接回后固件会重试。SCL 长时间未释放也会触发总线故障，日志归为 NACK。CRC 失败有独立错误提示。

正常串口输出示例

```text
SHT31 ACK T=30.00 C LED=ON
OLED ACK
```

## 用电压电流表核对负载和方向

在 `cube-led` 对应的开关灯电路副本中闭合 SW1。PA5 经 R1（330 Ω）接 D1 阳极，阴极接地。打开「电压电流表」，选「瞬时」，电流表先选 D1，电压表先选「同一支路的压降」。D1 从 A 指向 K，约 3.514 mA、2.035 V。改选 R1，参考方向为 1 → 2，约 3.514 mA、1.159 V。两段压降相加约为 3.195 V，末位受显示舍入影响。

将电压表切到「指定两个测点」，正表笔选 PA5 所在网络，负表笔选 GND。带载电压约为 3.195 V。输出模型含 30 Ω 内阻，LED 模型的导通压降为 2 V，动态电阻为 10 Ω。按模型计算，电流为 `(3.3 − 2) / (30 + 330 + 10) A`。以下实验分别从原接线开始。需要更改接线时先停止仿真，改好后重新启动并闭合 SW1。

| 操作 | 应看到的结果 |
| --- | --- |
| 点击 ⇅ 交换电压表笔 | 两点电压变成 −3.195 V，D1 支路电流仍为正 |
| R1 改为 1 kΩ | D1 约 1.250 mA，R1 压降约 1.250 V |
| 只对调 R1 两端接线 | R1 按 1 → 2 读出 −3.514 mA、−1.159 V。D1 仍亮 |
| 只对调 D1 阳极、阴极 | D1 反偏，A → K 压降约 −3.300 V，电流为 0 mA。PA5 仍输出高电平 |
| 将 D1 阳极移到独立、无驱动的网络 | 该测点对地电压和 D1 支路读数均未知。表计留空，真实零伏显示 0.000 |

改用 `cube-tim3` 时，R1 接到 PA6。示波器信号端接 PA6，参考端接地。电流表选 R1，电压表正端接地、负端接 PA6，切换到「平均」。稳定后累计 50 ms 仿真时间，R1 平均电流约 0.878 mA，两点平均电压约 −0.799 V。瞬时值随 PWM 相位变化。

[表计回归](../meter.test.mjs) 调用插件的真实固件运行时、表计采样和示波器共用的记录器，覆盖上述电气结果。符号坐标由测试生成，未操作 Windows 客户端窗口。可在开发包根目录独立复测。

```sh
node --test --test-isolation=none tests/upstream/meter.test.mjs
```

## 复测和重建

在项目根目录运行。内部测试资源为 `lab/upstream/cube/` 下的七个 BIN、`project/` 和 `f411-project/`，以及 `lab/debug-engines/` 内已构建的引擎与目标描述。温控程序还读取 `examples/display/cat/kitten.h`。仅运行已有镜像需要 Node.js，实测版本 24.14.0。

```sh
node --test --test-isolation=none tests/upstream/cube/*.test.mjs
```

[基础测试](machine.test.mjs) 按 [六份摘要](images.json) 拒绝错误镜像。[组合测试](thermal.test.mjs) 使用 [独立摘要](thermal.json)，通过 PinChannel、Network、Sht31 和 Ssd1306 核对电平、时钟延展、屏幕像素、串口输出、断线恢复和 PWM。仿真时钟为每微秒 1000 个刻度，主频由 MCU 的 RCC 提供。

在 Linux 或 WSL 上准备 Python 3.12、CMake 3.28、Ninja 1.11、GNU Arm Embedded 工具链及 newlib-nano。参考镜像使用 Ubuntu 的 `gcc-arm-none-eabi 15:13.2.rel1-2` 和 `libnewlib-arm-none-eabi 4.4.0.20231231-2`。编译器、优化选项或运行库不同可能导致镜像和符号地址改变。测试中的固定地址来自该批 ELF，仅在摘要匹配后检查。

```sh
out="lab/upstream/cube/rebuild"
python3 tests/upstream/cube/build.py --out "$out"
bash tests/upstream/cube/build-f411.sh lab/upstream/cube/f411-project "$out"
COSIM_CUBE_DIR="$out" node --test --test-isolation=none tests/upstream/cube/*.test.mjs
```

再次构建时指定新输出目录。工具链优先从 PATH 查找，也可使用 `lab/stm32-f1/cross/usr/bin` 下现有的交叉编译器。若 newlib 解压在独立目录，向 Python 命令传入 `--newlib "$prefix"`，向 Bash 命令传入环境变量 `NEWLIB="$prefix"`。该目录须包含 `usr/include/newlib` 和两个 MCU 对应的多库版本。只构建组合示例可加 `--variants thermal`，复测时只指定 `tests/upstream/cube/thermal.test.mjs`。

## 来源和分发范围

- F103 使用本地 CubeMX 6.14.0 生成的 STM32F103C8T6 工程，`test.ioc` 指定 STM32Cube FW_F1 V1.8.6。保留原 Core、CMake、启动文件、链接脚本和实际需要的驱动。精简了未用的 CMSIS 库，补齐同版 TIM、TIMEx、UART 的源文件与头文件。原版编译不启用补充模块。派生程序由 [构建脚本](build.py) 在副本的 `USER CODE BEGIN 2` 中插入调用或探针，并在副本中启用需要的 HAL 模块。原始工程未附独立的公开再分发许可，本地项目和镜像仅用于内部验收。
- F411 使用 [8Altair/GPIO-LED-cycle 固定版本](https://github.com/8Altair/GPIO-LED-cycle/tree/68571d1a803b3c5163b73d54988daf849f5f986d) 的 `GPIO.ioc`、Core、启动代码和 Drivers。CubeMX 6.15.0，STM32Cube FW_F4 V1.28.3。上游工程未附链接脚本，用 [F411VE 链接脚本](f411ve.ld) 和 [构建脚本](build-f411.sh) 编译，Flash 512 KiB、SRAM 128 KiB，软浮点、`-Os`。应用的 MIT 许可与版权声明见 `f411-project/LICENSE`。ST 和 Arm 组件保留各自声明。
- 两个工程均保留 HAL 的 LICENSE.txt，并附上 [F1 HAL v1.1.10](https://github.com/STMicroelectronics/stm32f1xx-hal-driver/blob/v1.1.10/LICENSE.md) 和 [F4 HAL v1.8.5](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/LICENSE.md) 的 BSD-3-Clause 正文。CMSIS 和设备头文件的声明在各工程的 `Drivers/CMSIS` 及其 Device 子目录中，含 Apache-2.0 文本。F1 另保留 STM32Cube 软件包的 `License.md`、`Package_license.md`，其中列出的中间件并未全部引入。
- 链接映射包含 newlib-nano 和 libgcc。两套工程的 `runtime-notices/` 保留 newlib 中 Berkeley、Red Hat 的版权条目、GPLv3 与 GCC Runtime Library Exception 3.1。此处为内部验收留档。对外分发前仍需按最终链接映射核对运行库条款、CubeMX 生成代码及小猫素材的授权范围。不得打包本机工具链、原始工作目录、日志、调试 ELF 或私有工程。
