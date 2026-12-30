# 传感器供电电流

启动仿真，选择传感器，查看 **VDD → GND（估算）** 支路。第一行显示传感器两端的电压及供电电流。下面的 SDA、SCL、DATA 或 SPI 支路分别显示信号脚电流。总线处于高电平且传感器释放数据脚时，数据脚电流可以为零，芯片仍在耗电。

在示例 04 中，可以观察 BH1750 的光照测量和 L3GD20 的陀螺仪采样。改变照度会改变测量结果。要观察不同的供电电流，请让固件切换测量模式。毫秒级的测量脉冲可能在面板两次刷新之间结束。

![TH1 单线空闲。供电电流估算为 0.060 mA，DATA 信号脚电流为零](./guide/sensor-current.png)

*示例 04 的 TH1 在 3.300 V 下显示 0.060 mA 待机基线。DATA 高电平时电流为 0.000 mA。图为打包面板读取联算模型的采样。*

## 估算依据

下表给出 3.3 V 仿真供电下的参考电流。手册的测试电压、温度和工作状态列在右侧。供电模型按这些参考点近似，未对原厂测试曲线做跨电压或温度插值。

| 传感器 | 采用的工作状态与参考电流 | 手册与条件 |
| --- | --- | --- |
| SHT31 | 单次测量空闲 0.2 µA，转换期间 600 µA | [Sensirion SHT3x-DIS，电气规格](https://sensirion.com/media/documents/213E6A3B/63A5A569/Datasheet_SHT3x_DIS.pdf#page=6)，单次模式，空闲值取 25 °C 典型值。按已有测量命令和转换时间切换，不计加热器。 |
| DHT11 | 只计 60 µA 待机基线 | [奥松 DHT11 v1.3，产品参数](https://aosong.com/userfiles/files/media/DHT11%E6%95%B0%E5%AD%97%E6%B8%A9%E6%B9%BF%E5%BA%A6%E4%BC%A0%E6%84%9F%E5%99%A8%E6%A8%A1%E5%9D%97.pdf#page=4) 列出 3.3～5.5 V、待机下限 0.06 mA 和测量上限 1 mA。[英文手册第 3 页](https://media.digikey.com/pdf/Data%20Sheets/Adafruit%20PDFs/DHT11_ProdManual.pdf#page=3) 也列出待机 60 µA，适用供电范围为 3.5～5.5 V。单线发送的时间无法确定内部采样窗口，模型省略测量脉冲，可能低估平均电流。 |
| BH1750 | 掉电 0.01 µA，开启后 120 µA。单次测量结束自动掉电，连续测量保持开启 | [ROHM BH1750FVI No.10046ECT01 第 2 页](https://cdn.velleman.eu/downloads/29/infosheets/bh1750fvi-e_datasheet.pdf#page=2)，VCC、DVI 均为 3.0 V，25 °C。掉电取无光时的典型值，开启取白光 LED 100 lx 时的典型值。未细分上电等待和实际光强。 |
| BMP280 | 睡眠 0.1 µA，正常模式转换间隔 0.2 µA，仅测温 325 µA，含气压转换 720 µA | [Bosch BMP280 数据手册第 7 页](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp280-ds001.pdf#page=7)，典型电流按 25 °C，睡眠和待机按 VDD、VDDIO 均为 1.8 V。含气压的整段转换采用测压典型峰值，未叠加测温电流，可能高估平均电流。 |
| L3GD20 | 掉电 5 µA，睡眠 2 mA，工作 6.1 mA | [ST L3GD20 Rev 2 表 5](https://www.st.com/resource/en/datasheet/l3gd20.pdf#page=10)，3.0 V、25 °C 典型值。[ST AN4505 工作模式](https://www.st.com/content/ccc/resource/technical/document/application_note/2c/d9/a7/f8/43/48/48/64/DM00119036.pdf/files/DM00119036.pdf/jcr%3Acontent/translations/en.DM00119036.pdf#page=8) 中 CTRL_REG1 的 PD 位为 0 时掉电，为 1 时按三个轴的使能位选择睡眠或工作。 |

## 如何计算

每颗器件独立取登记的 VDD 和 GND 引脚对应的实际网络。模型按 `R = 3.3 V / 参考电流` 在这两点之间接入等效电阻，状态改变时重新求解电路。显示电流为 `I = (VDD 电位 − GND 电位) / R`。供电线上出现压降时，这个读数会随之变化。求解器无法确定两端电位时，读数留空。

例如 DHT11 的待机负载为 55 kΩ。测试中在电源端和回流端各串入 100 Ω，计算得到约 59.78 µA，两个串联支路与传感器的电流应相等。这个测试直接接入求解器，图页仍要求按器件规则接好供电和地。

信号电流单独计算。上拉电阻、主控、显示屏和存储器等其他负载的功耗不包含在这五款传感器的供电估算中。整机续航和供电设计请以实际电路测量为准。

## 开发者复测

在仓库根目录使用 Node.js 24 运行以下命令。测试会检查局部电压、电流守恒、悬空读数、I²C 命令、SPI 寄存器及测量结束时的电流切换。

```sh
node --test --test-isolation=none src/tests/sensor-buses/sensor-power.test.mjs
```
