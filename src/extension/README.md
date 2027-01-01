# Prelude

在嘉立创 EDA 专业版的单页普通原理图上运行 ESP32、STM32 固件和电路。也可以直接搭接电源、运放、定时器、开关和负载，进行无主控联算。

顶栏只需「Prelude」。直接在当前普通原理图打开「Prelude → 联算控制条」，无需转换图纸。若曾安装早期测试包，请在扩展管理器中停用发布者为 Prelude 的 0.0.1，保留发布者为 Maplen 的 Prelude。

## 第一次运行

1. 在桌面端 4.1.x 的「高级 → 扩展管理器」启用 Prelude。打开一个只含一页的普通原理图，选择「Prelude → 帮助 → 环境自检」。仅提示本机目录不可用时仍可体验示例。
2. 在空白原理图选择「Prelude → 示例 → 智能温控灯」。扩展会放置器件、接线并绑定固件。无需编译程序或安装其他仿真扩展。
3. 打开「Prelude → 联算控制条」，点击「开始」。双击 SHT31，依次设为 22.5、29、30、29、28 °C。每次等到新的 `THERMO` 日志，再看 IO7 和 LED 支路电流。两次 29 °C 应分别对应灭灯和亮灯。
4. 用同一控制条暂停、继续、单步或停止。改线前先停止。要换另一项示例，请先导出记录、停止联算，在「Prelude → 原理图」释放当前会话，再打开新的空白单页。

**已有工程**可从「Prelude → 原理图 → 器件与引脚映射」核对模型与接线，双击主控导入固件。也可导入[配套工程](https://github.com/rfRedfeng/Prelude/tree/main/examples)，缺少程序时[从同版示例包恢复](https://github.com/rfRedfeng/Prelude/blob/main/docs/manual/firmware.md)。内置菜单另有 PWM 与虚拟仪器、LCD/OLED 双屏、三总线与 OLED、MQTT 温控灯。

## 仿真分析

在联算控制条分别开启「电压」「电流」，沿原图查看对地电压和线段平均电流。用「Prelude → 电路分析」打开电压、电流或功率分布。选择「电路定律与等效」核对节点分流、回路压降与公式，或在固定直流电阻网络中选择负载，比较戴维南预测和原图读数。

从「Prelude → 仿真分析」打开单项工具，或在「模块与测点」组合测量。各窗口共用本页的一份采集。选择「启动并暂停」，选网络与支路，点「应用并重新采集」，再推进指定时间。重新应用会替换本页采集。扫描后最后一档继续生效。「分析报告与导出」只读，可保存 HTML、CSV 或 JSON。详见[测量与报告](https://github.com/rfRedfeng/Prelude/blob/main/docs/manual/analysis.md)。

用「被控对象建模」观察通用一阶、温控、电机或 LED 响应。「固件 PID 调参」只调整已登记的仿真固件。连接实物请使用独立的[PID 串口调参](https://github.com/rfRedfeng/Prelude/blob/main/docs/manual/pid-device.md)，需宿主允许 Web Serial 且设备协议匹配。读回与下发均需手动预览、确认。CLI 和 MCP 不能通过该工具写入实物。

## 供电与数字电源

在「器件与引脚映射」选中原图的 Type-C 或直流连接器，明确指定 VBUS 与 GND。新增连接器入口默认断开。停机双击电源符号即可开关「作为电源输出」。独立的 3V3 符号按名称预填 3.3 V，可改成 6 V，关闭输出后只连接同名网络。已由稳压器或入口供电时不重复供电。USB-C 高压档仅模拟已协商的电压。原有器件、封装和接线保持不变。

停机双击器件，按需设置「参与仿真」或「启用固件仿真」。没有匹配模型的器件默认开路，请核对预检清单。支持测量倒灌的芯片可以填写允许值，未设限只记录峰值。超限提示位号和电流方向，联算继续。导线不设耐压。

用 AMS1117、LM1117 或 L7805CV 观察负载、压差与估算结温。电子负载可选恒流、恒阻或恒功率。[供电教程](https://rfredfeng.github.io/Prelude/power.html)包含 STM32F429 通过 ADC1 读取分压、TIM3 输出 PWM 调节降压电路的步骤。模型适合功能验证，未覆盖实物热设计与环路稳定性。

## 看电路、操作开关

- 「Prelude → 原理图 → 放置交互开关」可在光标处放置四脚开关。同侧 1、2 脚相通，另一侧 3、4 脚相通。把两侧串入支路，联算时单击开关切换通断。
- 控制条的「电流」独立开关导线动画。标记沿实际线段显示可确定的方向，速度随电流变化。关闭后保留 LED 亮度和异常标记。PWM 明暗取决于平均正向电流。用「Prelude → 仪器 → 电压电流表」读取数值。
- 控制条、主控面板、MCP 和 CLI 操作同一轮运行。运行时的指示标记不会写进图纸。无需转换页面或安装其他引擎扩展。多页、未登记器件或接线不完整时请先检查提示。
- 基础模型包括电感、电容、二极管、NE555、LDO、N-MOS、Buck、Boost 和运放。电源模型需要实际外接元件。请按[电路教程](https://rfredfeng.github.io/Prelude/analog.html)接线，器件精度和功率安全需要实物复核。

双击传感器可分别设置每次随机增减的幅度，查看 VDD 供电估算和信号脚电流。双击 OLED 或 LCD 查看实时画面。双击 W25Q32JV 打开「存储数据」，可按地址查看当前内容及最近编程快照。

停机后双击 STM32 主控，可导入主 Flash `.bin` 或 Intel HEX `.hex`。HEX 需要在主 Flash 基址包含向量表，不支持 Boot 偏移。详见[固件教程](https://rfredfeng.github.io/Prelude/firmware.html)。

## 帮助与隐私

[分步教程](https://rfredfeng.github.io/Prelude/) · [教程源码](https://github.com/rfRedfeng/Prelude/tree/main/docs/manual) · [报告问题](https://github.com/rfRedfeng/Prelude/issues)

关闭「允许外部交互」时，内置示例在扩展配置中记录绑定，重开时加载包内固件。自选固件仅在授权且本机存储可用时跨会话保存。参阅[权限图解](https://rfredfeng.github.io/Prelude/external-interactions.html)。可选 MQTT 连接会向用户指定的服务传输消息。使用外部 AI 工具前请确认工程访问范围。诊断报告由用户手动导出，提交问题前请检查附带材料。项目代码采用 Apache-2.0，随附资源分别适用包内 NOTICE 和 licenses 所列条款。
