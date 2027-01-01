# 组件来源与分发核对

[源码构建](../src/README.md) · [固定输入摘要](../src/REBUILD-INPUTS.sha256) · [NOTICE](../NOTICE) · [项目许可](../LICENSE)

Prelude 自有源码采用 Apache-2.0。第三方代码和数据保留各自的许可。下面的核对范围是 v1.0.0 独立扩展、源码归档及附带示例。旧集成实验、开发工具和示例工程中的外部器件资料需要分别判断。

## 源码与运行组件

| 组件及上游 | 实际使用方式 | 许可与保留材料 |
| --- | --- | --- |
| [嘉立创扩展 SDK](https://github.com/easyeda/easyeda-api-sdk) 1.6.32 | 修改注册入口、菜单、资源装配与打包逻辑。使用 `@jlceda/pro-api-types` 0.4.30 做类型检查，npm 版本见[依赖锁](../src/extension/package-lock.json) | [Apache-2.0](SDK-LICENSE.txt)。保留 SDK 声明，遵守上游商标说明。项目名称、图标和发布者不得暗示官方背书 |
| [esp32sim](https://github.com/mikroverk/esp32sim/tree/60e94fc398c7435fa393fff00d0f5fc1f31202f5) | 从固定 Rust 源码重建八个 ESP 目标配置，修改 MMIO 调度、双核推进、GPIO、I²C、UART 和调试接口 | [MIT](esp32sim-MIT.txt)。见 [C3/S3](../src/kernel/ESP/cpu/build.py)和[其他目标](../src/kernel/ESP/build-esp.py)的补丁 |
| [esp-emulator 1.2.0](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0) | 官方 Wasm 归档中的 CPU 模块、JS 绑定、SHT31 模型、协议文件和上游许可。原件按摘要恢复 | [Apache-2.0](../LICENSE)。保留 [协议绑定内嵌声明](ESP-PROTOCOL-NOTICES.txt)和归档中的 LICENSE |
| [esp-rom-elfs 20260528](https://github.com/espressif/esp-rom-elfs/releases/tag/20260528) | 直接使用八份指定硅版本的 ELF 字节。`.rom` 是资源名，配置见[获取脚本](../src/tools/prelude/prepare.py) | Espressif [明确授权 ELF 对象文件](https://github.com/espressif/esp-rom-elfs#copyrights-and-license)使用 Apache-2.0。ROM 源码未公开。保留[ROM 内第三方声明](firmware/ESP-IDF-COPYRIGHT.txt) |
| [STM32F1-emulator](https://github.com/danish9661/STM32F1-emulator/tree/1ac029b74482a3dd74ccddd6b42fd2a18dc96741) | 复用 CPU/内存实现，调整指令融合、时钟、寄存器观察与异常路径，构建 F103、F4 和系列调试 Wasm | [MIT](STM32F1-emulator-MIT.txt)。[F103 构建](../src/kernel/stm32f1/hal/build-core.py) · [F4 构建](../src/kernel/stm32f4/cpu/build.py) |
| [stm32-emu](https://github.com/danish9661/stm32-emu/tree/f17ac92af57f3759c33c51e3f2dd080ded3f8971) | 重建整机 Wasm 和 JS，调整 GPIO 读回、定时器、休眠与调度截止点。未打包上游游戏、演示内容或网络网关 | [MIT](../src/kernel/stm32/machine/STM32-EMU-LICENSE.txt)。[构建与修改](../src/kernel/stm32/machine/build.py) · [锁定的 Rust 依赖及补充声明](Rust-NOTICES.txt) |
| [pako 1.0.11](https://github.com/nodeca/pako/tree/1.0.11) | 整机 JS 的 DEFLATE 解压。源文件见 `kernel/stm32/machine/engine.mjs`，由[生成器](../src/kernel/stm32/machine/vendor.mjs)构建 | [MIT](../src/kernel/stm32/machine/PAKO-LICENSE.txt)。保留生成器和许可 |
| [ST 引脚数据](https://github.com/STMicroelectronics/STM32_open_pin_data) V3.0 | [生成脚本](../src/kernel/families/st-data.py)把选定封装和 GPIO 数据转为[目标表](../src/kernel/families/stm32.json)。已提交生成结果 | [BSD-3-Clause](../src/kernel/families/ST-PIN-LICENSE.txt)，保留版权、条件和免责声明 |
| SensorSim | 独立对照服务，使用各自的模型和运行时安装流程 | [MIT](../src/service/sensorsim/LICENSE) |

## STM32 寄存器描述

整机模型使用 50 份 CMSIS-SVD。构建器逐份检查原始 XML 中的 `SPDX-License-Identifier: Apache-2.0`，按原始字节压缩并保留版权声明，生成[资源摘要](../src/kernel/stm32/machine/assets.json)。48 份来自上述固定版 stm32-emu 的 `site/vendor/`。该版的 F103、F407 文件无内嵌许可，改用附有 ST 版权和 Apache-2.0 声明的 [STM32CubeIDE 文件镜像](https://github.com/fullyautomated/st-svd/tree/68cdcb4b913ad356422034f1965d9d287395f12a)。源地址和 SHA-256 固定在获取脚本。

| 资源名 | 对应 ST 数据 | 变更范围 |
| --- | --- | --- |
| `stm32f103cb.svd.bin` | [STM32F103.svd](https://github.com/fullyautomated/st-svd/blob/68cdcb4b913ad356422034f1965d9d287395f12a/STM32F103.svd) 1.5 | 旧版 1.1 的系统块清单发生变化，GPIO 基址和寄存器偏移相同 |
| `stm32f407.svd.bin` | [STM32F407.svd](https://github.com/fullyautomated/st-svd/blob/68cdcb4b913ad356422034f1965d9d287395f12a/STM32F407.svd) 1.8 | 旧版 1.2 的部分外设条目、命名和系统块发生变化，GPIO 基址和寄存器偏移相同 |

替换后在仿真中检查了 54 个整机配置的按键灯、F103/F407 时钟分频、CubeMX 的 GPIO、UART、DMA、PWM 和温控屏幕断线。此记录不保证每个寄存器或所有专用外设都兼容。旧本地清单若引用旧摘要，需要使用同版模型和生成器刷新，禁止跳过资源校验。

## 固件、图纸与分发

- STM32 温控示例使用 [HAL F1 v1.1.10](https://github.com/STMicroelectronics/stm32f1xx-hal-driver/tree/v1.1.10)（BSD-3-Clause）、[CMSIS Device F1 v4.3.5](https://github.com/STMicroelectronics/cmsis-device-f1/tree/v4.3.5)和 [Arm CMSIS 5.9.0](https://github.com/ARM-software/CMSIS_5/tree/5.9.0)（后两者为 Apache-2.0）。归档及摘要见[输入脚本](../src/kernel/stm32f1/hal/sources.py)，打包保留三份上游许可。F429 实验使用[自有 C 与汇编](../src/experiments/stm32-families/course/)，三总线示例另见[仪表盘与构建命令](../examples/04-Bus-Display/firmware/)。
- ESP32 固件的源码、构建环境和运行库声明见[固件清单](firmware/README.md)。开发者若加入网络、无线或加密功能，应按该次链接结果重新检查 SDK 和预编译库的分发条件。
- 旧的 SimulIDE 集成实验曾复用[原扩展](https://github.com/easyeda/eext-simulation-with-simulide)的入口和二进制。其[版权文件](SimulIDE-copyright.txt)和 [AGPLv3 许可](AGPL-3.0.txt)只作历史依据。独立包在普通原理图使用 Prelude 的电路求解器，不从旧扩展加载代码或 Wasm。旧包不属于本版可分发产物。
- [示例打包脚本](../tools/examples-archive.py)为 01–04 保留源码、LICENSE、NOTICE 和随固件分发的运行库声明。工程中嵌入的外部器件符号、封装和品牌图形仍待逐项核对来源与再分发条件。05–10 的可编辑电路也使用工程库，需一并复核。校验通过只说明文件和引用一致。
- VitePress [教程主题](../docs/manual/.vitepress/theme/index.ts)使用系统字体。[站点检查](../docs/manual/.vitepress/check.mjs)拒绝将 WOFF、WOFF2、TTF 和 OTF 文件打进静态网站。历史归档中的字体、工程内嵌字体、固件点阵字形和原有截图、动图仍需分别确认来源与许可。网站检查不覆盖这些材料。
- 分发前按实际附件逐项复核待审材料并确定公开范围。用户导入的私有图纸、固件、日志和投稿视频不随 Git 或扩展发布。
- 保留各组件适用的版权、条件和免责文本。对 Apache-2.0 材料，保留适用的 NOTICE 和修改说明，详见 [Apache 第 4 节](https://www.apache.org/licenses/LICENSE-2.0#redistribution)。对 MIT 组件保留[许可及版权声明](https://opensource.org/license/mit)。本清单记录具体输入与核验范围，不能替代新增材料的授权审查。
