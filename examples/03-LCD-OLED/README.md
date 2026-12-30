# 03 LCD 与 OLED 双屏

在空白仿真页选择「Prelude → 示例 → LCD/OLED 双屏」即可自动放置并绑定固件，从第 2 步开始。

1. 导入 [Prelude-03.epro2](Prelude-03.epro2)，直接打开保存好的仿真页。普通原理图供参考，无需再次转换。
2. 停机时双击 U1 核对固件。首次导入工程后若未绑定，请[导入同版配套压缩包中的 `firmware/cat-typing-c3.bin` 或用 MCP 绑定 `displays`](../../docs/manual/firmware.md#在已有图页恢复示例)。双击两块屏幕打开各自窗口。选择「高级 → Prelude → 运行 → 开始」。
3. 等待 LCD1602 逐字显示 `Hello world!!` 和 `=^.^=`，再观察 SSD1306 的小猫眨眼。关闭一个窗口后可双击原器件再次查看。
4. LA1 使用 I²C 七位地址解码，SDA 和 SCL 分别接 IO4、IO5。核对 LCD 背板 `0x27` 和 OLED `0x3C` 的写应答。如果只有一个地址，扩大采集窗口，按[双屏教程](../../docs/manual/displays.md)排查接线和上拉。

**修改显示内容**　把 [main.c](firmware/main/main.c) 的 `greeting` 改为不超过 16 个 ASCII 字符。[编译并导入](../README.md#修改固件)后检查两行字符和 OLED 动画。两帧位图均在 [kitten.h](firmware/kitten.h) 中。
