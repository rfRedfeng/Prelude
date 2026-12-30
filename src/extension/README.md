# Prelude

在嘉立创 EDA 专业版的原理图上运行 ESP32、STM32 固件。接入虚拟传感器，观察串口、引脚、支路电流和 I²C 信号，用示波器与逻辑分析仪同步排查问题。

## 第一次运行

1. 在专业版桌面端 4.1.x 的「高级 → 扩展管理器」导入并启用 Prelude。若出现替换其他扩展的提示，取消安装。无需另装 SimulIDE 引擎扩展。
2. 在空白 SimulIDE 类型仿真页选择「Prelude → 帮助 → 环境自检」。再点「Prelude → 示例 → 智能温控灯」，插件会放置电路并自动装载固件。
3. 双击主控或选择「Prelude → 图页 → 主控与日志」，点击「开始」。双击 SHT31 将温度从 22.5 调到 30 再回到 28 °C，观察 THERMO 日志、IO7 和 LED 支路电流。
4. 在其他空白页试试 PWM、双屏或 F429 三总线与 OLED。四个配套工程都能从菜单直接体验，无需编译。也可导入[同版示例工程](https://github.com/rfRedfeng/Prelude/tree/main/examples)保留原图布局。若缺少绑定，停机后双击主控，从同版配套压缩包的 `firmware/` 目录导入对应 BIN，或用 [MCP 切换到内置程序](https://rfredfeng.github.io/Prelude/firmware.html#在已有图页恢复示例)。

只需启动一次，固件、引脚电压、支路电流、传感器和仪器一起运行。未接线时双击器件可先看端子说明。主控的「ⓘ」可查引脚。需要测量时，从「Prelude → 仪器 → 电压电流表」选择支路。

顶部「Prelude → 运行」和主控面板控制同一轮联算，可在面板开始，再用菜单暂停、继续和停止。若 EDA 圆形播放按钮提示安装其他引擎，关闭提示，确认原生仿真已停止，再从主控开始。

Prelude 使用独立扩展身份，唯一正式版默认启用原生 `STREAM_DATA` 灯体、探针、时钟与开关控制。**运行 Prelude 仿真图页时请停用原版 SimulIDE 扩展**，避免双写原生仪表。中文 Windows 客户端 4.1.128 的原生播放栏可通过事件控制 Prelude；在仅装 Prelude 时顶部原生播放键是否放行独立 UUID 仍待 Windows 实机确认。单独的扩展状态通知无法反向控制原生引擎。从原生播放栏启动时，请用同排按钮暂停或停止。参阅[兼容性清单](https://github.com/rfRedfeng/Prelude/blob/main/docs/manual/compatibility.md)。仿真结果需要实物复核。

## 在空白仿真页开始

选择「Prelude → 示例」中的智能温控灯、PWM 与虚拟仪器、LCD/OLED 双屏、三总线与 OLED 或 MQTT 温控灯。扩展在空图页放置器件、布线并绑定对应固件。检查图纸后从「运行」开始。重复放置前请解除当前会话并另建空白页。F429 示例模块只引出实验所需的端子，完整封装请按具体型号选择。

双击传感器可分别设置每次随机增减的幅度，查看 VDD 供电估算和信号脚电流。双击 OLED 或 LCD 查看实时画面。双击 W25Q32JV 打开「存储数据」，可按地址查看当前内容及最近编程快照。

停机后双击 STM32 主控，可导入主 Flash `.bin` 或 Intel HEX `.hex`。HEX 需要在主 Flash 基址包含向量表，不支持 Boot 偏移。详见[固件教程](https://rfredfeng.github.io/Prelude/firmware.html)。

## 帮助与隐私

[分步教程](https://rfredfeng.github.io/Prelude/) · [教程源码](https://github.com/rfRedfeng/Prelude/tree/main/docs/manual) · [报告问题](https://github.com/rfRedfeng/Prelude/issues)

关闭「允许外部交互」时，内置示例在扩展配置中记录绑定，重开时加载包内固件。自选固件仅在授权且本机存储可用时跨会话保存。参阅[权限图解](https://rfredfeng.github.io/Prelude/external-interactions.html)。可选 MQTT 连接会向用户指定的服务传输消息。使用外部 AI 工具前请确认工程访问范围。诊断报告由用户手动导出，提交问题前请检查附带材料。项目代码采用 Apache-2.0，随附资源分别适用包内 NOTICE 和 licenses 所列条款。
