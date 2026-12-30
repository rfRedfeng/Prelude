# 给 F429 底板接一颗 SHT31

这个实验保留[公共底板](../circuit.json)上的 STM32F429、按键和两路灯，只用空闲的 PB6、PB7 连接外部温湿度传感器。温度达到 30.0 °C 时，固件拉低 PB1，点亮 D1。温度回落或通信失败时熄灯。

## 装配与接线

[装配脚本](assemble.mjs)从[已有的温控电路](../../../core/circuit/examples/thermal.json)取出 U2、R2 和 R3，放到公共底板的副本上。[通用 SHT31 驱动](../../../core/devices/sht31.ts)通过实际求解出的引脚电平收发数据。更换处理器时可以复用这个器件模型。

| 作用 | 接线 |
| --- | --- |
| 时钟 | PB6 与 U2.SCL 同网，R3 为 10 kΩ，上拉到 3V3 |
| 数据 | PB7 与 U2.SDA 同网，R2 为 10 kΩ，上拉到 3V3 |
| 电源和地址 | U2.VDD 接 3V3，GND 和 ADDR 接地，地址 0x44 |
| 指示灯 | 保留原板从 3V3 经 R1、D1 到 PB1 的低电平点灯支路 |

[固件](sensor.c)使用开漏 GPIO 实现软件 I²C。每 25 ms 发送一次 0x2400 单次测量命令，等待 18 个毫秒节拍，读取 6 字节，分别核对温度和湿度的 CRC。命令和转换公式见 [Sensirion SHT3x-DIS 数据手册第 4 节](https://sensirion.com/media/documents/213E6A3B/63A5A569/Datasheet_SHT3x_DIS.pdf#page=10)。这里只验证软件总线、现有传感器模型与模拟支路，未验证 STM32 硬件 I²C 控制器或实板电气时序。

**外接 SHT31 的激励属于 U2**，名称为 `temperature` 和 `humidity`。[片内温度实验](../devices/README.md)使用 U1 的 `temperatureC`。本例的 ADC1 转换次数始终为 0。

## 在仓库的 `src/` 目录运行

准备 Node.js 24.14 或更新的 24.x、Arm GNU 工具链和 [F429 CPU 构建环境](../../../kernel/stm32f4/cpu/README.md)。生成的电路、编译产物与清单都留在本地实验目录。

```bash
bash examples/f429/sensor/build.sh
lab=lab/stm32-f4
verify_f429_sensor() {
    node cli/cosim.mjs verify --resources "$lab" --assets "$lab/sensor.assets.json" \
      --circuit "$lab/$1.circuit.json" --case examples/f429/sensor/temperature.case.json \
      > "$lab/$1.report.json"
}
verify_f429_sensor sensor
verify_f429_sensor sensor-open || test "$?" -eq 1
node -e 'for (const n of ["sensor", "sensor-open"]) {
  const r = require("./lab/stm32-f4/" + n + ".report.json")
  console.log(n, r.status, r.firstDifference)
  console.table(r.evidence.samples.map(s => ({us:s.timeUs, reads:s.devices.U2.reads,
    T:s.memory[0].value/10, RH:s.memory[1].value/10, valid:s.memory[2].value, mA:s.currentsMA.D1.toFixed(3)})))
}'
node --test --test-isolation=none tests/f429/sensor.test.mjs
```

[验收用例](temperature.case.json)每步要求新增 1 次完整读取，核对固件写入 SRAM 的温湿度、通过两项 CRC 的累计帧数、PB1 电平和 D1 电流。正常板应获得 `pass`。

| 时刻 | 温度 | 相对湿度 | 固件累计有效帧 | D1 电流 |
| --- | --- | --- | --- | --- |
| 25 ms | 22.5 °C | 53.5% | 1 | 0 mA |
| 50 ms | 30.0 °C | 62% | 2 | 约 2.364 mA |
| 75 ms | 27.5 °C | 45% | 3 | 0 mA |

断线板只移除 U2 的 SDA 连接，保留 GPIO 侧的上拉。相同固件和用例应得到 `fail`，首处偏差出现在 25 ms，U2 的读取增量为 0，预期为 1。第一步灯本来就该熄灭，若只看灯会漏掉通信中断。

要自行改题，可修改用例中的激励和预期。固件把温度和湿度按十分之一单位分别写入 0x20000000、0x20000004，通过 CRC 的帧数写入 0x20000008。温度为带符号 32 位整数，CLI 的内存观测按无符号值显示。
