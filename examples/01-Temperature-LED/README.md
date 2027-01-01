# 01 温控灯

在空白原理图选择「Prelude → 示例 → 智能温控灯」即可自动放置并绑定固件，从第 2 步开始。

1. [安装 Prelude](../../docs/manual/quickstart.md)，导入 [Prelude-01.epro2](Prelude-01.epro2)，打开单页普通原理图。若需调整接线，先核对[器件与引脚映射](../../docs/manual/schematic.md)。
2. 停机时双击 U1 核对固件。首次导入工程后若未绑定，请[导入同版配套压缩包中的 `firmware/thermal.bin` 或用 MCP 绑定 `thermal`](../../docs/manual/firmware.md#在已有图页恢复示例)。双击 SHT31 并选手动输入。选择「Prelude → 联算控制条 → 开始」。
3. 依次输入 28、29、30、29、28 °C。每次等待「固件日志」中出现新的 `THERMO` 读数。IO7 应为低、低、高、高、低，灯支路的电流也应相应变化。两次 29 °C 的结果不同，因为程序在两个阈值之间保持上次状态。

**排查接线**　在副本停机，把 LED 支路从 IO7 移至 IO8。再次升到 30 °C，比较 `LED=ON` 日志与支路电流。停机恢复接线后重测。若出现 `retry`，检查 SHT31 地址 `0x44`、IO5 的 SDA、IO6 的 SCL 和上拉电阻。

**修改阈值**　在 [main.c](firmware/main/main.c) 中修改 `ON_CENTI_C` 和 `OFF_CENTI_C`。单位为 0.01 °C，开灯阈值须高于关灯阈值。[编译、导入并保存](../README.md#修改固件)后用新阈值复测。
