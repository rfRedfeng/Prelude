# Prelude

嘉立创 EDA 专业版的嵌入式软硬件协同仿真插件。给图上的 MCU 加载已编译固件，沿实际接线观察 GPIO、传感器、LED、屏幕和仪器波形。也可以用 CLI 或独立 MCP 在图页之外复测同一项硬件功能。

[安装和快速开始](docs/manual/quickstart.md) · [原理图转换](docs/manual/conversion.md) · [功能清单](docs/功能支持清单.md) · [开发者指南](docs/manual/developer.md)

## 三个示例

| 示例 | 在仿真里做什么 |
| --- | --- |
| [01 温控灯](examples/01-Temperature-LED/README.md) | 从原理图更新仿真图，运行 ESP32-C3 和 SHT31。升到 30 °C 亮，降到 29 °C 仍亮，到 28 °C 灭 |
| [02 开关、PWM 与仪器](examples/02-PWM-Instruments/README.md) | 用开关切换灯态，在四通道示波器看 PWM，通过逻辑分析仪解码通信，用电表核对支路电流 |
| [03 LCD 与 OLED](examples/03-LCD-OLED/README.md) | 固件经 I²C 驱动 LCD 文字和 OLED 位图，两个屏幕各有一个视图，可同时观察总线 |

### 温控灯与固件日志

![嘉立创仿真页和温控灯的实际固件日志](docs/assets/temperature.png)

### PWM 与四通道示波器

![实际演示中的 PWM 波形、频率与占空比](docs/assets/pwm-scope.png)

### 两块屏与 I²C 解码

![实际演示中的 LCD、OLED 及 I²C 逻辑分析](docs/assets/lcd-oled.png)

截图取自早期集成构建在嘉立创 EDA 专业版 4.1.128 的运行演示。候选包的验收范围见[验证记录](docs/验证状态.md)。

## 开始使用

- 有本地候选插件时，按[安装指南](docs/安装指南.md)导入，先走一遍[十分钟温控灯实验](docs/快速开始.md)。
- 仓库提供 `.epro2`、配套固件源码与说明。合并镜像可由 [ESP-IDF 固件开发指南](docs/固件开发指南.md)重建。
- 要从源码构建插件，使用 Node.js 24、Bash、Python 和[固定资源](src/README.md)。本目录收录源码、工程和文档。安装包、预编译 Wasm/ROM 与固件镜像走各自的分发审核。
- 没有 EDA 客户端时，可先跑[无头验收教程](docs/manual/headless.md)，或验证不依赖固件的求解器。

```bash
cd src
node cli/cosim.mjs capabilities
node --test --test-isolation=none tests/registry/*.test.mjs tests/circuit/*.test.mjs
```

## 项目结构

| 路径 | 内容 |
| --- | --- |
| [src/](src/README.md) | 共享求解、芯片与器件组件、嘉立创扩展、CLI、MCP 与测试 |
| [examples/](examples/README.md) | 三个独立示例工程和 ESP-IDF 固件源码 |
| [docs/](docs/manual/index.md) | 用户手册、测量教程和开发者指南 |
| [.github/workflows/docs.yml](.github/workflows/docs.yml) | GitHub Pages 的构建和发布配置 |

## 版本与许可

参赛候选固定为 **Prelude 0.0.1**，集成扩展 ID 保持与现有 SimulIDE 入口兼容。后续同号测试包请按文件摘要识别。参见 [CHANGELOG](CHANGELOG.md)。

该目录用于本地审阅发布准备。现有包和第三方许可按各目录保留，根目录许可以及 EEXT、Wasm、ROM、演示素材和固件的公开分发范围由维护者确认。 [许可与材料说明](licenses/README.md)
