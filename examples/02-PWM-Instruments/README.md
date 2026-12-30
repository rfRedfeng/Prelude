# 02 PWM 与虚拟仪器

在空白仿真页选择「Prelude → 示例 → PWM 与虚拟仪器」即可自动放置并绑定固件，从第 2 步开始。

1. 导入 [Prelude-02.epro2](Prelude-02.epro2)，直接打开保存好的仿真页。普通原理图供参考，无需再次转换。
2. 停机时双击 U1 核对固件。首次导入工程后若未绑定，请[导入同版配套压缩包中的 `firmware/pwm-layout-c3.bin` 或用 MCP 绑定 `pwm`](../../docs/manual/firmware.md#在已有图页恢复示例)。先断开 SW1 和 SW2，再选择「高级 → Prelude → 运行 → 开始」。
3. 在 SC1 的 CH4 上测 IO7 相邻上升沿的间距，应约为 10 ms。占空比在 10% 到 90% 间往返变化。闭合 SW1 应常亮，再闭合 SW2 应熄灭。两者均为低电平有效，SW2 优先。
4. 在同一次运行中打开 LA1 和 SC1，预约有重叠的采集区间。把 LA1 的 I²C 解码通道设为实际接到 IO4、IO5 的 SDA、SCL。核对 `0x44` 应答和温湿度日志。详见[双仪器采集与故障对照](../../docs/manual/pwm.md)。

**修改周期**　[layout.h](firmware/main/layout.h) 使用 `PWM_LAYOUT=1` 的接线。将 [main.c](firmware/main/main.c) 中的 `TICK_US` 从 500 改为 1000，保持 `PERIOD_TICKS=20`。[编译并导入](../README.md#修改固件)后再次测量，周期应约为 20 ms。
