---
layout: home
title: Prelude 使用与开发手册
hero:
  name: Prelude
  text: 在普通原理图上联算固件与电路
  tagline: 在嘉立创 EDA 专业版中运行固件。选择图中两次 29 °C 的采样，看看温控灯为何一次灭、一次亮。
  actions:
    - theme: brand
      text: 安装与快速开始
      link: /quickstart
    - theme: alt
      text: 从空白原理图开始
      link: /schematic
features:
  - title: 01　温控灯
    details: 把 SHT31 从 29 °C 调到 30 °C。看固件打印、IO7 电平和灯支路电流，找出错接的导线。
    link: /quickstart#温控灯教程
    linkText: 观察温度回差
  - title: 02　PWM 与虚拟仪器
    details: 拨动两只开关，同时接入示波器与逻辑分析仪，测量呼吸灯周期并解码 I²C。
    link: /pwm
    linkText: 对照两台仪器
  - title: 03　LCD 与 OLED
    details: 让两块屏幕共用一条总线。循着写地址和应答，检查字符和像素是否真的送到了对应器件。
    link: /displays
    linkText: 排查一块黑屏
---

## 从哪里继续

安装后可以[手绘开关灯并检查原理图](schematic.md)，也可以[直接放置温控灯](quickstart.md)。已导入配套工程时，先[确认主控绑定](firmware.md#在已有图页恢复示例)，直接打开「Prelude → 联算控制条」。

已有电路可以[在单页普通原理图直接联算](analog.md)。看电流沿实际接线分流，用 PWM 改变 LED 亮度，或搭一个无需固件的 NE555 定时器。

[电源入口、稳压器与数字电源](power.md)从给 Type-C 插座通电开始，带你观察 AMS1117 掉压，再用 F429 调节输出电压，测试负载和输入阶跃。

在空白原理图选择「Prelude → 示例」，可一次放置电路并绑定配套固件。三个入门实验之后，试试 [04 F429 三总线与 OLED](buses.md)，在同一块屏幕核对光照、气压、温湿度、三轴角速度和外置 Flash。也可以用 [MQTT 温控灯](https://github.com/rfRedfeng/Prelude/blob/main/docs/reference/mqtt.md) 联调已授权的消息服务。

| 目标 | 建议顺序 |
| --- | --- |
| 验证自己的程序 | [查芯片](chips.md) → [核对原理图](schematic.md) → [加载固件](firmware.md) → [看日志与单步](debug.md) |
| 检查接线 | [器件清单](compatibility.md) → [仪器与协议](measure.md) → [故障排查](troubleshooting.md) |
| 测量电源响应 | [电源接线](power.md) → [扫描、对比与报告](analysis.md) → [PID 调参](pid-firmware.md) |
| 自动复测 | [CLI 与 Prelude MCP](headless.md) → [CI 验收](components.md#把实验接入-ci) |
| 编写组件 | [三层架构](developer.md) → [新增器件和替换引擎](components.md) → [路线图](roadmap.md) |

本手册对应 [Prelude v1.0.0](https://github.com/rfRedfeng/Prelude/releases/tag/v1.0.0)。[兼容性清单](compatibility.md)列出待验证项。首页按温控固件的两个阈值演示预期灯态，完整实验在插件内执行。
