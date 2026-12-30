---
layout: home
title: Prelude 文档
hero:
  name: Prelude
  text: 嵌入式仿真手册
  tagline: 选择主控与引擎，加载 ESP-IDF 或 STM32 HAL 固件，用日志、指令和波形检查接线。
  actions:
    - theme: brand
      text: 开始第一个实验
      link: /quickstart
    - theme: alt
      text: 查支持的芯片
      link: /chips
features:
  - title: 芯片与登记制
    details: 按料号、封装和目标 ID 查询主控与引擎，确认模型覆盖的外设。
    link: /chips
  - title: 编译与加载
    details: 选择 ESP-IDF 编译目录、合并镜像或 STM32 主 Flash BIN。
    link: /firmware
  - title: 日志与指令调试
    details: 跟随串口输出，按 TAG 筛选，查看 PC、寄存器与 RAM。
    link: /debug
  - title: 从原理图开始
    details: 按实例匹配模型，核对脚号和网络，转换到独立仿真页。
    link: /conversion
  - title: 观察器件和波形
    details: 手选 GPIO，查看屏幕、日志、示波器、逻辑分析仪和电表。
    link: /measure
  - title: 扩展组件
    details: 为插件和独立求解接入同一个传感器、屏幕或仪器模型。
    link: /developer
---

## 选择路线

| 你现在要做的事 | 阅读顺序 |
| --- | --- |
| 学生第一次上手 | [温控灯教程](quickstart.md) → [接仪器并核对读数](measure.md) |
| 验证自己的程序 | [查芯片](chips.md) → [核对原图脚号](conversion.md) → [加载固件](firmware.md) → [看日志与单步](debug.md) |
| 在 CI 或 AI 中复测 | [命令行、独立 MCP 与图页 MCP](headless.md) |
| 新增器件或编写文档 | [开发者指南](developer.md) · [器件开发计划](roadmap.md) · [文档站维护](publishing.md) |
