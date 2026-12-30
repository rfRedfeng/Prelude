# STM32F429 三种总线与外置 SPI Flash

这份固件用 GPIO 模拟 I²C、DHT 单线和 SPI 时序，固件日志通过 USART1 输出。插件和独立求解可用同一份二进制。

| 主控引脚 | 接线 |
| --- | --- |
| PB6、PB7 | I²C SCL、SDA，各用 4.7 kΩ 接 3V3。接两颗 BH1750、BMP280、SSD1306 |
| PB8 | DHT11 DATA，4.7 kΩ 上拉到 3V3 |
| PB12、PB13、PB14 | SPI SCK、MOSI、MISO，共用模式 3 |
| PB9、PB15 | 陀螺仪 CS、Flash CS，分别用 4.7 kΩ 接 3V3 |
| PA9 | USART1 TX，115200 8N1 |

LX1 ADDR 和 BMP280 SDO 接地，LX2 ADDR 接 3V3。BMP280 CSB、Flash WP 和 HOLD 接 3V3。所有器件共地。完整端子映射在 [circuit.json](circuit.json)。

## 构建和独立验收

从 `src/` 执行。准备 Node.js 24、ARM 交叉工具链和 `lab/stm32-f4/stm32f429.wasm`。编译器不在 PATH 时，设置 `CROSS_COMPILE` 为工具链的实际前缀。

```bash
bash examples/f429/sensor-buses/build.sh
node cli/cosim.mjs verify \
  --circuit examples/f429/sensor-buses/circuit.json \
  --assets lab/stm32-f4/sensor-buses.assets.json \
  --case examples/f429/sensor-buses/check.case.json \
  --resources lab/stm32-f4
node --test --test-isolation=none tests/sensor-buses/buses.test.mjs
```

预期为 `pass`。MCP 可把同三份 JSON 传给 `cosim_verify`，并以相同资源目录启动。

| 验收项 | 可核对结果 |
| --- | --- |
| BH1750 | 首次转换完成前返回旧值 0。两颗传感器分别读到 300、925 lx，只把 LX1 调到 450 lx，串口和 OLED 同步变化 |
| BMP280 | 读取 0x58 芯片 ID，转换期间状态为忙，等待后得到 98050 Pa、29.5 °C。实验固件使用这颗虚拟器件固定校准参数对应的补偿公式 |
| DHT11 | 首次读到 55 %RH、25 °C，紧接发起第二次请求无应答。等满采样间隔后读到 55 %RH、35 °C |
| L3GD20 | 读到 0xD4，三轴原始值为 10000、−5000、2000 |
| W25Q32JV | 读到 EF 40 16。没写使能时仍为 FF，跨页末编程在页内回绕，忙状态清除后读到 A5 和 5A。写 FF 保留已有 0 位，擦除后恢复 FF |

固件结果从 `0x20000000` 按 32 位字保存。验收文件列出各个偏移和值，可在插件的 SRAM 调试区核对。
