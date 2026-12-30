<div align="center">
  <img src="docs/manual/public/prelude.svg" width="92" alt="Prelude 波形标志">
  <h1>Prelude</h1>
  <strong>让原理图，运行起来。</strong>
  <p>给嘉立创 EDA 专业版里的主控加载固件，沿着真实接线看引脚、总线和屏幕如何响应。</p>
  <p>#嘉立创EDA AI生态热身赛</p>
  <a href="LICENSE"><img alt="自有源码 Apache-2.0" src="https://img.shields.io/badge/source-Apache--2.0-136e82"></a>
  <a href="src/README.md"><img alt="Node 24" src="https://img.shields.io/badge/Node.js-24.x-397646"></a>
  <a href=".github/workflows/ci.yml"><img alt="持续集成" src="https://img.shields.io/badge/CI-GitHub_Actions-225db4"></a>
  <a href="docs/releases.md"><img alt="Prelude V1.0.0" src="https://img.shields.io/badge/EEXT-v1.0.0-5842a1"></a>
  <p><a href="docs/安装指南.md">安装</a> · <a href="examples/README.md">示例工程</a> · <a href="docs/manual/index.md">使用手册</a> · <a href="docs/architecture.md">架构</a> · <a href="CONTRIBUTING.md">参与开发</a></p>
</div>

## 从一盏灯开始

把温度从 28 °C 调到 30 °C，再降到 29 °C。为什么同样是 29 °C，升温时灯灭，降温时灯亮？打开主控日志，对照传感器读数和 GPIO 电压，就能看见固件怎样处理回差。

[![温控灯仿真中调整温度，观察日志和 LED](docs/assets/temperature.gif)](examples/01-Temperature-LED/README.md)

| [02 · 开关、PWM 和仪器](examples/02-PWM-Instruments/README.md) | [03 · LCD 与 OLED](examples/03-LCD-OLED/README.md) |
| --- | --- |
| ![示波器和逻辑分析仪采样](docs/assets/instruments.gif) | ![固件逐字写入 LCD，并在 OLED 显示图案](docs/assets/displays.gif) |
| 拨动开关，测量 PWM 周期，查看 I²C 应答。 | 在同一条总线上查看两个地址对应的画面。 |

动图取自早期版本实录。V1.0.0按主控实例加载固件。仿真结论限于已建模的器件、固件和观测窗口，板级时序与实物可靠性仍需另验。

## 选择使用方式

- **已有插件**　备份原插件和工程，按[安装指南](docs/安装指南.md)导入 EEXT。打开 [01 温控灯](examples/01-Temperature-LED/README.md)，[编译固件](docs/固件开发指南.md)，双击主控绑定镜像，开始仿真。插件沿用 SimulIDE 身份，可能替换现有安装。
- **使用自己的原理图**　[确认器件与引脚](docs/manual/conversion.md) → [观察电压与协议](docs/manual/measure.md) → [核对支持范围](docs/功能支持清单.md)。
- **命令行或 AI 复测**　[CLI](docs/reference/cli/README.md) 和 [MCP](docs/reference/mcp/README.md) 可以独立运行。按[按键灯教程](docs/manual/headless.md)对比正确接线和断线的首处偏差。

V1.0.0 只需安装一个 `Prelude-v1.0.0.eext`，包含仿真、测量和指令级调试。安装包与 SHA256SUMS 通过 [GitHub Releases](https://github.com/rfRedfeng/Prelude/releases) 管理。可用范围见[验证状态](docs/验证状态.md)。源码检出不含完整运行资源，见[构建说明](src/README.md)。

## 开始开发

在根目录使用 Node.js 24.14+ 的 24.x，无需安装 EDA 或准备固件即可运行下面的检查。

```bash
cd src
node cli/cosim.mjs capabilities
node --test --test-isolation=none tests/registry/*.test.mjs tests/circuit/*.test.mjs
```

| 要改什么 | 从这里开始 |
| --- | --- |
| MCU、指令执行和调试 | [引擎接口](src/kernel/port.ts) · [芯片适配](src/kernel/README.md) · [STM32 型号](docs/manual/stm32.md) |
| 传感器、显示屏和仪器 | [器件清单](src/core/devices/catalogue.ts) · [器件开发](docs/manual/developer.md) · [协议解码](src/core/measurement/protocols/) |
| 电路求解与时间推进 | [求解器接口](src/core/solver/solver.ts) · [仿真时钟](src/core/runtime/) |
| 图页、命令行与验收 | [扩展](src/extension/README.md) · [独立装配器](src/cli/assembly.mjs) · [验收判据](docs/reference/verification/README.md) |

[提交 Issue](https://github.com/rfRedfeng/Prelude/issues/new/choose) · [贡献与 PR 流程](CONTRIBUTING.md) · [变更记录](CHANGELOG.md) · [文档目录](docs/README.md)

**Maplen.**　Prelude 自有源码采用 [Apache-2.0](LICENSE)。集成包、第三方引擎和素材另见[许可与引擎复用](licenses/README.md)。
