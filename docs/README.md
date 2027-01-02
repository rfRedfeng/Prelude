# Prelude 文档

[仓库首页](../README.md) · [教程首页](manual/index.md) · [示例工程](../examples/README.md) · [常见问题](guides/常见问题.md)

## 按目录浏览

- [manual](manual/index.md) 是教程网站源文件。[guides](guides/) 收录安装、操作与固件开发速查。
- [development](development/) 说明架构和图页控制协议。[reference](reference/) 收录命令、接口与报告格式。
- [validation](validation/) 收录验收方法、实机记录和发布流程。[原生接入证据](原生接入证据.md)保留原有技术支持链接。

## 按任务查找

| 目标 | 阅读顺序 |
| --- | --- |
| 测量与报告 | [测量、扫描与报告](manual/analysis.md) · [固件调参](manual/pid-firmware.md) · [温控、电机和 LED](manual/plants.md) · [自动化与交付](manual/analysis-tools.md) |
| 调试电源 | [原图供电与数字电源](manual/power.md) → [电子元件与联算](manual/analog.md) → [自动验收](validation/acceptance.md) |
| 打开第一张图 | [安装和回退](guides/安装指南.md) → [温控灯](manual/quickstart.md) → [示例工程手册](guides/示例工程手册.md) |
| 扩展实验 | [PWM 与双仪器](manual/pwm.md) · [LCD 与 OLED 双屏](manual/displays.md) · [F429 三总线与 OLED](manual/buses.md) · [MQTT 温控灯](reference/mqtt.md) |
| 排查异常 | [环境自检与恢复](manual/troubleshooting.md) · [兼容性和已知问题](manual/compatibility.md) |
| 调试自己的电路 | [固件开发](guides/固件开发指南.md) · [原理图与绑定](manual/schematic.md) · [测量](manual/measure.md) |
| 查主控和引擎 | [芯片清单与登记制](manual/chips.md) → [编译 HAL 或 ESP-IDF](manual/firmware.md) → [调试日志与单步](manual/debug.md) |
| 选择模型 | [功能清单](guides/功能支持清单.md) · [STM32 封装](manual/stm32.md) · [传感器总线](manual/sensor-buses.md) · [信号发生器](manual/generator.md) |
| 批量验收 | [入门](manual/headless.md) · [CLI](reference/cli/README.md) · [Prelude MCP](reference/mcp/README.md) · [固件与传感器 CI](validation/acceptance.md) · [报告](reference/verification/README.md) |
| 开发与维护 | [架构与替换点](development/architecture.md) · [构建](../src/README.md) · [器件开发](manual/developer.md) · [运行器件和引擎接入示例](manual/components.md) · [文档站](manual/publishing.md) |
| 发布 | [贡献流程](../CONTRIBUTING.md) · [版本与发布](validation/releases.md) · [许可](../licenses/README.md) · [验证状态](validation/验证状态.md) · [路线图](manual/roadmap.md) |
