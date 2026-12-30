# 传感器与 SPI Flash

在含本功能的 Prelude 集成开发包中，从「EDA-Cosim」器件库放置器件。「传感器」提供 BH1750、BMP280、DHT11 和 L3GD20。「存储器」提供 W25Q32JV。两种求解入口共用同一个器件模型，数据由固件经实际网络收发。双击传感器可以按实例改环境输入，双击 Flash 可以查看容量、忙状态及编程和擦除计数。

## 连线与模型范围

| 器件 | 接线 | 能力 |
| --- | --- | --- |
| BH1750 | VDD 接 3V3，GND 接地，SCL/SDA 分别上拉。ADDR 接地为 0x23，接 3V3 为 0x5C | 单次和连续测光、测量等待、MTreg、两字节读回。可调 `illuminance` |
| BMP280 | VDD、CSB 接 3V3，GND 接地，SCL/SDA 分别上拉。SDO 接地为 0x76，接 3V3 为 0x77 | I²C 芯片 ID 0x58、固定模拟校准参数、强制和正常测量、状态和原始读数。可调 `pressure`（hPa）和 `temperature`（°C） |
| DHT11 | VDD 接 3V3，GND 接地，DATA 接可双向使用的 GPIO，经 4.7 kΩ 上拉 | 主机低电平至少 18 ms，传感器开漏回复并发送 40 位含校验数据。模型启动等待 1 s，接受的请求间隔至少 2 s。可调 `temperature` 和 `humidity` |
| L3GD20 | VDD 接 3V3、GND 接地。SCK、MOSI、MISO 接主控，CS 独立使用低有效片选 | SPI 模式 3，WHO_AM_I 0xD4，三轴角速度、量程、输出数据率与连续寄存器读取。可调 `rateX`、`rateY`、`rateZ`（°/s） |
| W25Q32JV | VDD、WP、HOLD 接 3V3，GND 接地。SPI 信号线可和陀螺仪共用，CS 独立 | 4 MiB，SPI 模式 0 或 3，JEDEC ID EF 40 16。支持读、快速读、写使能、页编程、4 KiB 扇区擦除和忙状态 |

建议空闲时拉高各 SPI 片选。W25Q32JV 页编程最多在页内循环，数据位只能从 1 编程到 0，擦除后回到 FF。独立仿真会话各有一份空白 Flash，重新启动会话会清空这份模型。当前按所列功能建模，气压滤波、陀螺仪 FIFO 和中断、Flash 地址保护与 Quad SPI 尚待扩展。

## 定时随机的范围

双击传感器，点「定时随机」可先查看模型范围，再填写每个字段的下限和上限。点击「启用随机」才会开始变化。运行或暂停时均可以设置上下限、周期和种子。上下限相等时该字段保持固定。同一初值和种子可以复测。面板中的数值是传感器环境输入，固件输出还会受到转换时序、分辨率及量程设置影响。

| 器件 | 模型允许的环境输入 |
| --- | --- |
| SHT31 | 温度 −40～125 °C，湿度 0～100 %RH |
| BH1750 | 照度 0～100,000 lx |
| BMP280 | 气压 300～1,100 hPa，温度 −40～85 °C |
| DHT11 | 温度 0～50 °C，湿度 20～90 %RH |
| L3GD20 | 每轴 −2,000～2,000 °/s |

暂停时仍可通过双击器件设置手动输入或随机范围。设置后环境值立即显示，仿真时钟保持暂停。继续运行或单步后，固件在下一次总线读取时看到新数据。定时随机的周期按仿真时间走。信号发生器可在暂停时改配置，单次脉冲可安排在下次推进时触发。

## STM32F103 课堂主演示

图页使用 STM32F103C8 课堂接线模块，用嘉立创 EDA 原生网络标签连接 I²C、单线和 SPI 的各段短线。同一张图上，同名标签属于同一网络。四颗 LED 对应 I²C、DHT11、SPI 陀螺仪和 SPI Flash。加载 `f103-sensor-buses.bin` 后等待约 3.5 秒仿真时间，四灯应全部点亮。停机后移除某个器件引脚到标签的整段短线，或者改掉其中一个标签名，再启动观察对应灯保持熄灭。完整引脚表和编译、CLI 复现步骤见仓库 `src/examples/f103/sensor-buses/README.md`。

## 复现 F429 三总线实验

1. 依照仓库 `src/examples/f429/sensor-buses/circuit.json` 的接线搭建图页，给 F429 加载由同目录构建脚本生成的 `sensor-buses.bin`。
2. 双击两颗 BH1750，将 LX1 设为 300 lx、LX2 设为 925 lx。启动后查看固件日志，OLED 顶部显示按 LX1 照度生成的条形图。只调整 LX1 时，LX2 的读数保持原值。
3. 在独立求解中可用验收脚本在 235 ms 把 LX1 调到 450 lx，核对 OLED 条形图从 12 列增至 18 列，串口显示 LX1 的新读值。在 1.45 s 后调高 DHT11 的温度，等待下一次有效采样。
4. 分别断开 LX1 的 SDA、移除 DHT11 的上拉、断开陀螺仪或 Flash 的 CS。用验证报告比较受影响的读数。每次恢复原接线再复测。

复现命令、引脚表、内存结果见仓库 `src/examples/f429/sensor-buses/README.md`。插件图页装配、独立 CLI 和 MCP 已用同一份真实编译的 F429 固件联测。Windows 原生图页使用同一套器件库进行 F103 和 F429 接线与验收。独立图页验收时钟和顶部原生运行的证据分别记录。SHT31 新放置的符号将右侧脚名收进框内，旧工程如果仍显示缓存符号，可在副本中通过工程库按来源更新该符号，并核对原有接线。

协议资料分别见 [ROHM BH1750FVI](https://www.mouser.com/datasheet/2/348/bh1750fvi-e-186247.pdf)、[Bosch BMP280](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp280-ds001.pdf)、[Aosong DHT11 时序](https://www.manualslib.com/answers/4487222/aosong-dht11-data-output-format-guide.html)、[ST L3GD20](https://www.st.com/resource/en/datasheet/l3gd20.pdf) 和 [Winbond W25Q32JV](https://media.digikey.com/pdf/Data%20Sheets/Winbond%20PDFs/W25Q32JV_RevI_5-4-21.pdf)。
