# 04　STM32F429 三总线与 OLED

把两颗光照传感器接在同一条 I²C 总线上，再加一颗单线温湿度传感器和两个共用 SPI 的器件。用 OLED 判断新的输入是否到达固件，再用逻辑分析仪和断线实验找出实际传输路径。

> 本例仅用于仿真。复位自检会写入外置 SPI Flash 并擦除首扇区，不要在带数据的实物板上运行。

## 一键搭建

1. [安装并自检](quickstart.md#安装-prelude)后，新建空白 SimulIDE 类型仿真页。在「高级 → Prelude → 示例」选择「三总线与 OLED」。插件放置器件、接线并为 F429IG 绑定内置程序。
2. 也可以导入 [Prelude-04.epro2](https://github.com/rfRedfeng/Prelude/blob/main/examples/04-Bus-Display/Prelude-04.epro2) 并打开已有仿真页。不要再放置另一套器件。停机后双击主控核对镜像，缺失时按[恢复步骤](firmware.md#在已有图页恢复示例)导入 `f429-bus-display.bin` 或用 MCP 绑定 `buses`。
3. 双击 OLED1，核对 SSD1306、七位地址 `0x3C` 和 128 × 64 分辨率。打开两颗 BH1750，记下 LX1、LX2 的初值。
4. 选「Prelude → 运行 → 开始」。等仿真时间至少推进 1.5 秒，再核对第一组 DHT11 数据。仿真时间可以在主控窗口查看。

## 看懂同一块屏幕上的数据

| 总线与主控引脚 | 怎么区分器件 | 要检查的读数 |
| --- | --- | --- |
| I²C，PB6 为 SCL，PB7 为 SDA | LX1 地址 `0x23`，LX2 为 `0x5C`，BP1 为 `0x76`，OLED1 为 `0x3C` | 两颗 BH1750 的照度、BMP280 的温度与气压 |
| 单线，PB8 接 DATA | TH1 为 DHT11，检查数据线上拉和请求间隔 | 温度与相对湿度 |
| SPI，PB12、PB13、PB14 分别接 SCK、MOSI、MISO | PB9 选中 GY1，PB15 选中 FL1。两条 CS 分开接，低电平选中 | L3GD20 三轴读数、W25Q32JV 的标识和读写结果 |

这些引脚按**本例固件**的接线使用。查看[器件手册](sensor-buses.md)了解供电、上拉、电平和地址脚。Flash 的 JEDEC 标识应为 `EF 40 16`，这颗外置 Flash 和用于保存主控程序的本机 Flash 分别管理。

### 按工程位号核对上拉电阻

工程图中 R1 至 R5 各为 **4.7 kΩ**，R7 为 **10 kΩ**。每只电阻一端接 3.3 V，另一端按下表核对。

| 位号 | 上拉的信号 | 图中连接 |
| --- | --- | --- |
| R1 | SCL | U1 的 PB6 与四个 I²C 器件共用 |
| R2 | SDA | U1 的 PB7 与四个 I²C 器件共用 |
| R3 | DHT_DATA | U1 的 PB8 与 TH1 的 DATA |
| R4 | GY_CS | U1 的 PB9 与 GY1 的 CS |
| R5 | FL_CS | U1 的 PB15 与 FL1 的 CS |
| R7 | MQ1.TX | 仅上拉 MQ1 的发送端。U1 的 PA9 接 MQ1.RX，数据单向上报 |

在 Prelude 电压电流表中选中传感器，可分别查看 [VDD 供电估算和信号脚电流](sensor-power.md)。例如 TH1 把 DATA 拉低时，信号电流通过 R3。总线空闲时 DATA 电流为零，TH1 仍有待机电流。

### 八行读数怎样对应到固件

[显示程序](https://github.com/rfRedfeng/Prelude/blob/main/examples/04-Bus-Display/firmware/dashboard.h)每轮通过串口打印一行 JSON 数据，OLED 只重写变化的列。在主控的「固件日志」中检查 `fw` 是否为 `v1.0.0`。第一次采样完成前，`dht_c` 和 `rh` 可以为 `null`。

| 屏幕行 | 对照方法 |
| --- | --- |
| 1 至 3 | `I2C 76:58` 中 `76` 是气压传感器地址，`58` 是芯片 ID。`23` 与 `5C` 后显示两颗 BH1750 的照度，气压以 Pa 显示 |
| 4 | 启动时 `DHT11 WAIT` 表示还没发出第一次请求，`ERR` 表示读取失败。首次请求至少等待 1 秒，后续请求相隔至少 2 秒 |
| 5 至 6 | `SPI D4` 后看 X、Y、Z 三轴。只改一轴的输入，观察对应字段变化 |
| 7 至 8 | `F:EF4016` 后显示忙状态。正常的读写、回绕和擦除检查以 `OK` 结束。每次复位只执行一次，会改写模拟的外置 Flash |

在 FL1 双击打开「存储数据」，按[存储页图解](sensor-buses.md#查看-w25q32jv-存储数据)对照当前页和最近一次编程结果。传感器可按[定时随机图解](sensor-buses.md#设置每次随机变化的幅度)独立设置单次变化幅度。

## 改输入、查总线、复测

1. 只将 LX1 切为手动并改变照度，记下新旧数值。再改变 TH1 温度。继续运行至少 2.5 秒仿真时间。检查 OLED 上 LX1 和 TH1 更新，LX2 保持原值。若启用了定时随机，先将需要比较的输入固定。
   - 可复测一组固定输入。初始 LX1 设为 300 lx，LX2 为 925 lx，TH1 设为 25 °C、55 %RH。第一组稳定后把 LX1 改成 450 lx，TH1 改成 35 °C。应看到 `lx1`、`dht_c` 变为 450 和 35，`lx2`、`rh` 仍为 925 和 55。
   - 同一条串口记录中，`jedec` 应为 `EF4016`。`page_end`、`page_start` 和 `erased` 分别应为 165、90 和 255，对应十六进制 A5、5A 和 FF。
2. 想进一步核对时，停机并从「Prelude → 仪器」添加逻辑分析仪。接参考地，D0 接 PB7，D1 接 PB6。在[七位 I²C 解码](measure.md)中指定 D0 为 SDA、D1 为 SCL。分别找两颗 BH1750 的地址应答和发往屏幕的写入。按仿真时刻和位号对照屏幕变化。
3. 在测试副本上停机，只断开 **U1 的 PB9 到 R4 分叉点**之间的水平线段，保留 R4 与 GY1 的连接。R4 使 GY1 的片选保持高电平。保持固件不变，重新启动并等 1.5 秒仿真时间。OLED 第五行应为 `SPI 00 X:-- DPS`，第六行为 `Y:-- Z:--`，串口三轴值均为 `null`。FL1 仍能读出 `EF4016`。停机后恢复原线，再启动应恢复 `SPI D4` 与三轴读数。
4. 导出需要的观测后停止，保存、退出并重开。核对 F429IG 与程序名，按[恢复指南](firmware.md#重开工程后怎样继续)重新运行。

## 可选实验 把串口 JSON 发给 MQTTX

不配置服务器时可以直接在主控串口和 OLED 观察传感器。联网实验使用已获授权的 MQTT 服务。MQ1 的 RX 接 U1 的 **PA9（USART1 TX）**，MQ1 的 TX 只经 R7（10 kΩ）上拉到 3.3 V。本例单向上报，无法通过下行消息控制主控。

1. 停机后双击 MQ1，在「连接与串口」填写服务地址和独立 Client ID。串口模式选「文本透传」，速率 115200，数据格式 8N1。固件约每 525 ms 仿真时间发送一行 JSON，每行对应一条消息。
2. 上行主题可用 `prelude/04/telemetry`，下行主题可填 `prelude/04/unused`。透传模式要求两个主题。确认服务地址和本次访问权限后保存。使用 MQTTX 连接同一服务，换一个客户端标识，订阅上行主题。
3. 从「Prelude → 运行 → 开始」启动。把 LX2 调到 925 lx，BP1 调到 980.5 hPa、29.5 °C，GY1 三轴调到 87.5、−43.75 和 17.5 °/s。其余保持默认值。等 DHT11 第一次读数后，对照 OLED、U1 串口和 MQTTX 的消息。

```json
{"fw":"v1.0.0","lx1":300,"lx2":925,"pa":98050,"bmp_c":29.5,"dht_c":25,"rh":55,"x_dps":87.50,"y_dps":-43.75,"z_dps":17.50,"jedec":"EF4016","page_end":165,"page_start":90,"erased":255}
```

如果串口正常但没有消息，先比较 MQ1 接收字节数和错误数，再检查客户端标识、主题权限和服务连接。停止仿真后断开测试客户端。需要双向控制时另做 [MQTT 温控灯](https://github.com/rfRedfeng/Prelude/blob/main/docs/reference/mqtt.md)，该实验使用 ESP32-C3 和 AT 指令。

## 修改程序与自动验收

[04 固件源码](https://github.com/rfRedfeng/Prelude/tree/main/examples/04-Bus-Display/firmware)使用裸机 C。准备 Arm GNU 工具链，并从仓库根目录运行以下命令。

```bash
bash examples/04-Bus-Display/firmware/build.sh
```

停机后双击主控，导入 `src/lab/prelude-examples/f429-bus-display.bin`。先只修改显示文本，核对数据仍来自真实的总线读写。恢复对照时可以导入原始镜像。使用 [Prelude MCP](headless.md) 时，可向 `cosim_firmware` 传入当前会话、图框、主控位号和 `"example":"buses"`。

仓库另有 [F429 总线回归](sensor-buses.md#复现-f429-三总线实验)。它用专门的固件与固定时刻检查寄存器、像素和断线偏差。04 使用持续刷新的多行数据显示固件。审核结果时请核对镜像名称、摘要与本次检查的电路。

[传感器与 SPI Flash](sensor-buses.md) · [固件与单步调试](debug.md) · [排查异常](troubleshooting.md)
