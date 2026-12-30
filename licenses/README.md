# 许可与引擎复用

Prelude 自有源码按 [Apache-2.0](../LICENSE) 发布。保留 [NOTICE](../NOTICE) 和原文件声明。文档、标志、录像、位图、工程中嵌入的符号和外部运行资源需按各自来源判断，根许可不替代第三方授权。

## 随 Git 提供

| 组成 | 许可和处理 |
| --- | --- |
| 嘉立创扩展 SDK 1.6.32 | [Apache-2.0](../src/extension/LICENSE)。保留 SDK 声明，在 NOTICE 记录构建与接入修改 |
| STM32 整机适配 | [stm32-emu 固定版本](https://github.com/danish9661/stm32-emu/tree/f17ac92af57f3759c33c51e3f2dd080ded3f8971) 的 [MIT 声明](../src/kernel/machine/STM32-EMU-LICENSE.txt)和 [pako MIT 声明](../src/kernel/machine/PAKO-LICENSE.txt)。[生成脚本](../src/kernel/machine/vendor.mjs)与引擎模块一同保留。另查 SVD 数据来源 |
| SensorSim 对照服务 | 按[原 MIT 许可](../src/service/sensorsim/LICENSE)保留 |
| 三个示例的固件 | [固件依赖声明](firmware/)。发布镜像前按实际链接清单核对 ESP-IDF、FreeRTOS、Newlib 与 GCC 运行库等 |

## 由构建者准备的资源

| 后端 | 复用方式 |
| --- | --- |
| STM32F103、F407、F429 | 从 [STM32F1-emulator](https://github.com/danish9661/STM32F1-emulator/tree/1ac029b74482a3dd74ccddd6b42fd2a18dc96741) 取固定的 CPU 与内存实现。[MIT](STM32F1-emulator-MIT.txt)。按系列编译 Wasm，保留修改说明。STM32 HAL、CMSIS 与示例工程单独核对 |
| ESP32-C3/S3 等 | [esp32sim](https://github.com/mikroverk/esp32sim/tree/60e94fc398c7435fa393fff00d0f5fc1f31202f5) 为 [MIT](esp32sim-MIT.txt)。保留调度和引脚改动说明。[esp-emulator](https://github.com/espressif/esp-emulator) 1.2.0 的本地许可为 Apache-2.0。按具体版本检查 [ROM ELF](https://github.com/espressif/esp-rom-elfs)、模型、示例固件及其他依赖 |
| 嘉立创 SimulIDE 集成路径 | [原扩展](https://github.com/easyeda/eext-simulation-with-simulide) 1.10.1 清单写有 Modified BSD，但包内 [copyright.txt](SimulIDE-copyright.txt) 分作者声明 GPLv3 和 AGPLv3，另附 [AGPLv3 全文](AGPL-3.0.txt)。[集成打包脚本](../src/extension/build/packaged.ts)沿用上游 ID，并标明 AGPL-3.0-or-later |

## 发布前逐项核对

- 修改或分发 Apache-2.0 文件，保留相关版权、许可与适用的 NOTICE，修改文件注明变更。MIT 部件保留版权和许可。参见 [Apache 第 4 节](https://www.apache.org/licenses/LICENSE-2.0) 与 [MIT 正文](https://opensource.org/license/mit)。
- 独立求解使用自有节点求解器，运行 CLI 无需安装 SimulIDE。集成构建把修改入口与 JS、Wasm 放入同一 EEXT。不要仅凭扩展清单将整包归入 Apache-2.0 或 BSD。
- 外发集成包前先核清上述声明差异、各上游的再分发范围和组合条件。对适用的作品提供对应源码、修改说明、构建安装脚本与许可。修改后的 AGPL 程序若支持用户通过网络交互，还需核对第 13 节的源码提供要求。见 [AGPL 第 5、6、13 节](https://opensource.org/license/agpl-v3)。
- 本仓未收录全部集成资源和对应上游源码。GitHub 工作流仅生成草稿。核对具体版本的源码、固件、标志、工程与录屏素材后再决定公开范围。
