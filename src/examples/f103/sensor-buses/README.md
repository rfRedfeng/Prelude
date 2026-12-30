# STM32F103 四灯总线实验

用一颗 STM32F103C8T6 和四颗 LED 检查三种总线。同一份固件驱动两颗 BH1750、一颗 BMP280、一颗 DHT11、一颗 L3GD20 和一颗 W25Q32JV。插件中的「STM32F103C8」示例模块提供本实验使用的 MCU 端子。实体芯片或最小系统板需按实际供电脚、BOOT0 和复位要求接线。

| 指示灯 | MCU 引脚 | 亮灯条件 |
| --- | --- | --- |
| D1 | PA0 | 两颗 BH1750 和 BMP280 均有有效读数 |
| D2 | PA1 | DHT11 的第一个与间隔后的帧通过校验，紧接发起的短间隔请求无应答 |
| D3 | PA2 | SPI 读取到 L3GD20 ID，完成三轴读取 |
| D4 | PA3 | 检查 Flash 的写使能、页内回绕、已编程位、忙状态和扇区擦除，擦除后读回 FF |

## 接线

示例图按主控与验收灯、I²C、DHT11、SPI 分区。各区用原生同名网络标签联通。为模拟断线，请断开器件引脚和它自己的标签之间的短线，或把该端标签改为独立名字。

| 引脚 | 用途 |
| --- | --- |
| PB6、PB7 | I²C SCL、SDA。各用 4.7 kΩ 上拉到 3V3，连接 LX1、LX2、BP1 和 OLED1 |
| PB8 | DHT11 DATA，4.7 kΩ 上拉 |
| PB12、PB13、PB14 | SPI 的 SCK、MOSI、MISO，共用模式 3 |
| PB9、PB15 | 陀螺仪 CS、Flash CS，各用 4.7 kΩ 上拉 |
| PA0～PA3 | 分别经 330 Ω 接四颗 LED 阳极，阴极接地 |

LX1 的 ADDR 和 BMP280 的 SDO 接地，LX2 的 ADDR 接 3V3。BMP280 的 CSB 与 Flash 的 WP、HOLD 接 3V3。使用 3.3 V 共地。每次实验的精确端口和阻值见 [CircuitIR](circuit.json)。

## 编译与验证

准备 Node.js 24、ARM 交叉编译器和 F103 Wasm。可以沿用 `lab/stm32-f1/hal/stm32f103.wasm` 或实验资源目录中的 `stm32f103.wasm`。从仓库的 `src/` 运行。编译器不在 PATH 时，用 `CROSS_COMPILE` 指定工具链前缀，也可以用 `F103_WASM` 指向本地 Wasm。

```bash
bash examples/f103/sensor-buses/build.sh
node cli/cosim.mjs verify \
  --circuit examples/f103/sensor-buses/circuit.json \
  --assets lab/stm32-f1/bus-class/f103-sensor-buses.assets.json \
  --case examples/f103/sensor-buses/check.case.json \
  --resources lab/stm32-f1/bus-class
node --test --test-isolation=none tests/sensor-buses/classroom.test.mjs
```

在插件中给 U1 加载 `f103-sensor-buses.bin`，点「Prelude → 运行 → 开始」。仿真时钟约 3.5 秒后四颗灯都应点亮。停机后断开 LX1 的 SDA、TH1 的 DATA、GY1 的 CS、FL1 的 CS 中的一处，再启动。应只有对应的指示灯保持熄灭。恢复接线后重复正例。

F103 固件采用 GPIO 实际驱动三种总线，以 SysTick 测量 DHT11 高电平持续时间。使用 HSI 8 MHz。F429 的详细读数和 SRAM 断言见 [F429 工程](../../f429/sensor-buses/README.md)。
