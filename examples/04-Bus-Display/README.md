# 04 三总线与 OLED

在同一张图上用 STM32F429IG 采集 I²C、DHT11 单线和 SPI 设备。OLED 和串口显示固件通过引脚实际读到的数据。MQTT 为可选上报，离线可以完成全部传感器实验。

> 仅在仿真环境运行。上电自检会对虚拟 SPI Flash 执行页编程和首扇区擦除。切勿直接在有数据的实体板上运行。

## 运行

1. 安装 Prelude，导入 [Prelude-04.epro2](Prelude-04.epro2)，直接打开保存的仿真页。也可在全新的空白仿真页选择「高级 → Prelude → 示例 → 三总线与 OLED」，自动放置并绑定固件。
2. 停机时双击 U1 核对固件。首次导入工程后若未绑定，请[导入同版配套压缩包中的 `firmware/f429-bus-display.bin` 或用 MCP 绑定 `buses`](../../docs/manual/firmware.md#在已有图页恢复示例)。打开 OLED1，选择「高级 → Prelude → 运行 → 开始」。没有开发环境也可运行。
3. 默认两颗 BH1750 初始都是 300 lx。为便于区分，双击 LX2 调到 925 lx。再把 BP1 设为 980.5 hPa 和 29.5 °C，把 GY1 三轴设为 87.5、−43.75 和 17.5 °/s。等待约 1.5 秒**仿真时间**并观察屏幕。
4. 将 LX1 改为 450 lx、TH1 温度改为 35 °C。观察第二行和第四行，LX2 应仍为 925 lx。DHT11 首次读取前显示 `WAIT`，每次有效请求间隔约 2.1 秒。读取失败会显示 `ERR`，修复后等下一轮再看。
5. 停止仿真，保存并重开工程，核对 U1 的本机 Flash。换机或重建主控后若未恢复，按第 2 步重新绑定。运行会从复位开始，虚拟外置 Flash 也会重新初始化。

## 如何读屏

下表取自上述设定下的模拟宿主验证。第一行显示的温度来自 BP1，第四行来自 TH1。地址、设备 ID、状态寄存器、校验和及 Flash 字节以十六进制表示。

| OLED 行 | 参考内容 | 读数 |
| --- | --- | --- |
| 1 | `I2C 76:58 BP:29.5C` | BMP280 的地址、芯片 ID 和温度 |
| 2 | `23:300 5C:925 LX` | 两颗 BH1750 的地址与照度，单位 lx |
| 3 | `P:98050 PA BUSY:08` | 气压，单位 Pa。08 为测量期间读到的状态 |
| 4 | `DHT11 25C 55% SUM:50` | 校验通过的温湿度和帧校验和 |
| 5 | `SPI D4 X:87.50 DPS` | L3GD20 芯片 ID 和 X 轴角速度 |
| 6 | `Y:-43.75 Z:17.50` | Y、Z 轴角速度，三轴单位为 °/s，当前量程为 ±250 °/s |
| 7 | `F:EF4016 BUSY:03/03` | W25Q32JV 的 JEDEC ID 和编程、擦除期间的状态 |
| 8 | `FF>A5/5A>A5>FF OK` | 禁写、页内回绕、禁止把 0 写成 1、擦除后读回 |

## 接线核对

U1 使用只引出 12 个引脚的 STM32F429IG 示例模块。原理图从左向右依次放置主控和显示、上拉电阻、单线与 SPI 器件、I²C 传感器，左下角是串口 MQTT 连接器。所有电源设为 3.3 V，NRST 接高电平，R1 至 R5 均为 4.7 kΩ 上拉。

| U1 引脚 | 接到哪里 | 重点检查 |
| --- | --- | --- |
| PB6、PB7 | LX1、LX2、BP1、OLED1 的 SCL、SDA | R1 拉高 SCL，R2 拉高 SDA。LX1 的 ADDR 接地，LX2 的 ADDR 接高电平 |
| PB8 | TH1 的 DATA | R3 拉高单线数据脚 |
| PB12、PB13、PB14 | GY1 和 FL1 的 SCK、MOSI、MISO | 两个器件共用三根线，MOSI 和 MISO 分别连接同名引脚 |
| PB9、PB15 | GY1 和 FL1 各自的 CS | 两路低有效片选分别由 R4、R5 拉高 |
| PA9 | MQ1 的 RX | 只发送遥测，MQ1 的 TX 通过 R7 独立上拉 |

OLED1 地址为 0x3C。BP1 的 CSB 接高电平、SDO 接地，地址为 0x76。FL1 的 WP 和 HOLD 均接高电平。若两颗光照计读数无法独立调节，先检查 ADDR 是否接成相同电平。

## 故障与恢复

1. 使用工程副本，先按默认参数运行，确认 OLED 第五行以 `SPI D4` 开头、末行以 `OK` 结尾。
2. 停机后只删除 U1 的 PB9 到 R4 分叉点之间的水平线段，保留 R4 与 GY1 的连接。R4 将片选维持在高电平。
3. 重新启动，等待 1.5 秒仿真时间。第五行应显示 `SPI 00 X:-- DPS`，第六行显示 `Y:-- Z:--`，串口 JSON 的三轴值均为 `null`。同一 SPI 总线上的 FL1 仍能读出 `EF4016` 并完成自检，光照、温湿度与气压仍可读取。
4. 停机后重新连接 PB9 与 R4 分叉点，启动并确认 `SPI D4` 和三轴读数恢复。

## 可选的 MQTT 上报

PA9 接 MQ1 的 RX，MQ1 的 TX 经 R7 的 10 kΩ 上拉，不向 U1 回传命令。USART1 用 115200 8N1，每约 525 ms 发送一行 JSON。尚未采到的温湿度为 `null`。

停机双击 MQ1，选择串口透传，填写有权使用的服务器和独立客户端 ID。上行主题可用 `prelude/04/telemetry`，下行主题可填 `prelude/04/unused`。确认本次连接权限，再运行仿真。从另一客户端订阅上行主题，对照 U1 串口和 OLED。没有配置服务器时只使用本地读数。需要双向控灯时使用「示例 → MQTT 温控灯」。

```json
{"fw":"v1.0.0","lx1":300,"lx2":925,"pa":98050,"bmp_c":29.5,"dht_c":25,"rh":55,"x_dps":87.50,"y_dps":-43.75,"z_dps":17.50,"jedec":"EF4016","page_end":165,"page_start":90,"erased":255}
```

## 修改、编译及验收

[dashboard.h](firmware/dashboard.h) 定义 5×7 字形、八行显示、采样时序和串口上报。启动代码、三种总线和传感器读取复用 [buses.c](../../src/examples/f429/sensor-buses/buses.c)，由 `PRELUDE_BUS_DISPLAY` 选择本例入口，链接脚本为 [flash.ld](../../src/examples/f429/generator/flash.ld)。BMP280 的补偿公式针对本项目的虚拟校准参数。

在仓库根目录用 Bash、`arm-none-eabi-gcc` 13.2.1 和 GNU objcopy 2.42 运行下列命令。如工具链不在 PATH，可以设置 `CROSS_COMPILE` 指向含 `arm-none-eabi-` 的工具前缀。

```sh
bash examples/04-Bus-Display/firmware/build.sh
```

产物为 `src/lab/prelude-examples/f429-bus-display.bin`。停机后双击 U1 选「导入固件」。可修改 `format_rows` 的文字或 `telemetry` 字段，重新编译再导入。屏幕每行至多 21 个字符，新字符需补字形。

[发布输入验证](../README.md#验收发布输入)会读取本工程的符号、引脚和导线，在模拟宿主中运行真实编译固件，先检查总线、电源和六个上拉电阻，再对照 PB9 断线与恢复接线的两帧离线画面，随后核对四帧调参后的 OLED 像素、串口和内存 MQTT 代理收到的七条消息。该测试不连接外网。Windows 工程导入、窗口渲染和外部服务器需单独验收。更多操作见[综合教程](../../docs/manual/buses.md)。

## 维护配套工程

直接体验可使用随附的 `Prelude-04.epro2`。维护者调整布局后，可将包含 MQ1 的完整独立仿真工程导出为副本，用 [normalize.py](normalize.py) 统一工程名和库来源，清除文档头、图框中的用户和审阅者信息，检查器件引用。脚本保留原有接线。先在新目录检查结果，发布前另行检查自定义文字和附图。

```sh
python examples/04-Bus-Display/normalize.py examples/04-Bus-Display/Prelude-04.epro2 --output src/lab/bus-preview
```

生成的 `src/lab/bus-preview/Prelude-04.epro2` 可作为独立工程重新导入。更换交付版布局后需同步更新示例放置数据并重新验收。
