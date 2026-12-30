# STM32F103 用一条 I²C 总线驱动两块屏

按下 SW1，OLED 的大字从 LOW 变为 HIGH，PA0 滑块右移，LCD 第二行显示 `PA0 HIGH   #0001`。松开后滑块左移，计数变为 0002。两块屏的内容都来自 [F103 固件](screens.c)。固件读 PA0，绘制 128×64 位图，编排两行字符，再用 GPIO 向两个地址写数据。

## 在插件里试用

1. 按下表在图上连线。完整供电、启动和按键连接见 [CircuitIR](circuit.json)。这是独立求解器的电路输入，嘉立创 EDA 入口使用自己的原理图。
2. 在「仿真模型与引脚」选择 STM32F103C8T6、SSD1306 OLED 128×64 和 LCD1602 HD44780 + PCF8574。两块屏都按 GND、VCC、SCL、SDA 的功能逐一映射，核对实际符号脚序。
3. 按下文构建后，双击主控，导入 `lab/display/screens.bin`，从主 Flash 的 `0x08000000` 运行，点「Prelude → 运行 → 开始」。等待约 350 ms 仿真时间看首帧。切换 SW1 后保持至少 250 ms 仿真时间再看下一帧。
4. 用「Prelude → 运行 → 开始」启动，保持器件详情关闭。在 Windows 专业版 4.1.128 上，每块屏幕各有一个独立浮窗，按位号核对画面。双击 U2 和 U3 可放大核对。用「查看接线与引脚采样」查看总线连接。主控窗口默认只看自己的引脚。

| 器件 | 连接与用途 |
| --- | --- |
| U1 STM32F103C8T6 | PB6（42 脚）接 SCL，PB7（43 脚）接 SDA，两个 GPIO 配成开漏 |
| U2 OLED | SSD1306，7 位地址 `0x3C`，VCC 接 3V3，GND 接地，SCL、SDA 与 U3 共用 |
| U3 LCD | HD44780 + PCF8574，7 位地址 `0x27`，供电和总线与 U2 相同 |
| R1、R2 | SCL、SDA 分别用 4.7 kΩ 上拉到 3V3 |
| SW1、R3 | PA0（10 脚）用 10 kΩ 下拉到地，按键闭合时接 3V3 |
| U1 状态脚 | PA5（15 脚）报告 OLED 应答，PA6（16 脚）报告 LCD 背包应答，可用逻辑分析仪观察 |

## 离线构建与回放

从仓库根执行。需要 Bash、Node 24、Arm GNU 工具链。缺少 `lab/stm32-f1/hal/stm32f103.wasm` 时，先按 [F103 构建说明](../../kernel/stm32f1/hal/README.md)运行 `bash kernel/stm32f1/hal/build.sh`。示例构建脚本将固件、内核副本和资源校验值写入 `lab/display/`。

```sh
bash examples/display/build.sh
node cli/cosim.mjs run --resources lab/display \
  --circuit examples/display/circuit.json --assets lab/display/screens.assets.json \
  --case examples/display/steps.json > lab/display/frames.json
node tests/display/firmware.test.mjs
```

[回放步骤](steps.json)按相对时长输入，表中时刻为累计仿真时间。打开 `frames.json`，按 `samples[].displays[].uid` 找 U2 和 U3。`pixels` 按行排列，每字节高位在左，LCD 另提供 `lines` 和 `backlight`。LCD 首行为 `STM32F103  READY`。

| 时刻 | OLED | LCD 第二行 | PA5、PA6 |
| --- | --- | --- | --- |
| 150 ms | 正在写显存，尚未开屏 | `PA0 LOW    #0000` | 低、高 |
| 350 ms | LOW，滑块靠左 | `PA0 LOW    #0000` | 高、高 |
| 600 ms | HIGH，滑块靠右 | `PA0 HIGH   #0001` | 高、高 |
| 700 ms | 保持按下，写入次数不变 | `PA0 HIGH   #0001` | 高、高 |
| 950 ms | LOW，滑块靠左 | `PA0 LOW    #0002` | 高、高 |

## 自动验收屏幕

构建后运行 [v2 验收用例](verify.json)，把完整报告留在本地。

```sh
node cli/cosim.mjs verify --resources lab/display \
  --circuit examples/display/circuit.json --assets lab/display/screens.assets.json \
  --case examples/display/verify.json > lab/display/verification.json
node tests/display/verify.test.mjs
```

用例通过 `kind: "display"` 和器件 `uid` 选择屏幕。`pixel` 的 `x`、`y` 从左上角 (0, 0) 开始，`line` 的 `row` 从 0 开始，按整行比较，保留空格。`pixel`、`on`、`backlight` 使用布尔值。未声明的内容不参与判定。

正常结果为 `pass`。[反例测试](../../tests/display/verify.test.mjs)仅取消按下 SW1，报告的 `firstDifference` 会指出 600 ms 时 U2 的 (95, 42) 仍亮，U3 的第二行也保持低电平。缺帧、同一器件有多帧、坐标越界、像素数据不完整，或显示警告导致画面无法确认时，对应画面判据返回 `unverified`。关屏时仍可检查开屏状态和全黑像素，字符行无法判定。

## 如何识别断线

固件在第九个时钟释放 SDA，读取 PB7 和 PB6 的输入电平。每次刷屏前清零状态脚，只有对应地址及全部数据均收到 ACK 才置高。PCF8574 的 ACK 只证明背包收到了数据，仍要检查 LCD 的字符和像素。

[断线测试](../../tests/display/firmware.test.mjs)分别把 U2 或 U3 的 `terminals.SDA` 改为 `null`，验证该屏无写入、对应状态脚为低，另一块屏仍随按键更新。移除 R1 或 R2 会导致总线失去上拉，两块屏都保持空白，两个状态脚都为低。

## 适用范围

- 这一电路采用仿真模块的 3.3 V 供电约定，只验证固件、引脚和显示协议。实体模块需另核对供电、电平和接插件定义。
- 固件按 [SSD1306 Rev 1.1](https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf) 的水平寻址方式发送 8 页像素，使用 A0、C0 方向。LCD 按 [HD44780U 图 24](https://cdn.sparkfun.com/assets/9/5/f/7/b/HD44780.pdf#page=46) 进入四位模式，背包 P0、P1、P2、P3 分别为 RS、RW、E、背光，P4 至 P7 接 D4 至 D7。
- 固件轮询按键，只记录轮询时观察到的电平变化，计到 9999 后回到 0000。传输期间的短脉冲可能漏计。此示例使用 GPIO 软件 I²C，未覆盖硬件 I²C 控制器、读事务或时钟拉伸。
- [I²C 写入端点](../../core/devices/i2c-sink.ts)按 [NXP UM10204 第 3.1 节](https://www.nxp.com/docs/en/user-guide/UM10204.pdf)建模七位地址和应答。背板的端口含义按本例指定的接法，器件参考 [TI PCF8574](https://www.ti.com/lit/ds/symlink/pcf8574.pdf)。
- 仅支持上述固定地址与背板脚序。OLED 实现页、水平、垂直寻址和反显，未模拟硬件滚动和模拟对比度。LCD 使用自制字模和自定义字符，未覆盖完整扩展字库、忙标志读取、闪烁及真实执行延时。屏幕颜色和背光是示意。见[窗口复验](../../../docs/reference/verification/README.md)。
