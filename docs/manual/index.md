---
layout: home
title: Prelude 使用与开发手册
hero:
  name: Prelude
  text: 让原理图，运行起来。
  tagline: 在嘉立创 EDA 专业版中运行固件。选择图中两次 29 °C 的采样，看看温控灯为何一次灭、一次亮。
  actions:
    - theme: brand
      text: 安装与快速开始
      link: /quickstart
    - theme: alt
      text: 查看芯片支持
      link: /chips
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

在空白仿真页选择「高级 → Prelude → 示例」，可一次放置电路并绑定配套固件。三个入门实验之后，试试 [04 F429 三总线与 OLED](buses.md)，在同一块屏幕核对光照、气压、温湿度、三轴角速度和外置 Flash。也可以用 [MQTT 温控灯](https://github.com/rfRedfeng/Prelude/blob/main/docs/reference/mqtt.md) 联调已授权的消息服务。

| 目标 | 建议顺序 |
| --- | --- |
| 验证自己的程序 | [查芯片](chips.md) → [转换原理图](conversion.md) → [加载固件](firmware.md) → [看日志与单步](debug.md) |
| 检查接线 | [器件清单](compatibility.md) → [仪器与协议](measure.md) → [故障排查](troubleshooting.md) |
| 自动复测 | [CLI 与 Prelude MCP](headless.md) → [CI 验收](components.md#把实验接入-ci) |
| 编写组件 | [三层架构](developer.md) → [新增器件和替换引擎](components.md) → [路线图](roadmap.md) |

本手册对应 Prelude v1.0.0。首页按温控固件的两个阈值演示预期灯态，完整实验在插件内执行。
