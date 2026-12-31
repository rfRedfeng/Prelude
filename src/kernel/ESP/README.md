# ESP 芯片组件与离线复核

[内核总览](../README.md) · [完整来源和许可](../../../licenses/README.md)

| 型号 | 装配路径 | 已覆盖范围 |
| --- | --- | --- |
| ESP32-C3、ESP32-S3 | [引脚模型](package.ts) · [CPU 构建](cpu/build.py) | GPIO、软件总线、硬件 I²C0、UART1、SPI2 收发 DMA、温控与调试 |
| ESP32、ESP32-C5、ESP32-C6、ESP32-P4、ESP32-S31 | [目标配置](esp.json) · [调试内核](esp.ts) · [构建](build-esp.py) | ROM 启动、UART0、GPIO、软件总线、硬件 I²C0、UART1、SPI2 收发 DMA，P4 分两个修订版 |

两条路径复用 [mikroverk/esp32sim](https://github.com/mikroverk/esp32sim/tree/60e94fc398c7435fa393fff00d0f5fc1f31202f5)（[MIT](../../../licenses/esp32sim-MIT.txt)）。Prelude 在构建时适配 MMIO、双核调度、GPIO 与调试。ROM 来自 [Espressif esp-rom-elfs](https://github.com/espressif/esp-rom-elfs)，兼容运行路径另用 [esp-emulator](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0)。两者的 Apache-2.0 声明及第三方材料见[来源清单](../../../licenses/README.md)。

## C3 与 S3 的引脚级验证

[入口](index.ts)的 `installEsp(models)` 向指定注册环境安装 C3 和 S3。只需单个目标时可调用 `models.installProcessor(espPackage('C3'))`。装配器根据主控 UID 绑定镜像，并只读取该引擎声明的 Wasm 和 ROM。图纸、文件访问及网络均由外层处理。

| 实验 | 主控目标与独立引擎 | 需要的本地文件，路径相对 `lab/` |
| --- | --- | --- |
| [C3 温控灯](../../tests/esp/c3.json) | `esp32c3`、`esp32sim`，GPIO5/6/7 | `c3-core/c3.wasm`、`c3-core/c3.rom`、`thermal-led/temperature-led-c3.bin` |
| [S3 虚拟转接](../../tests/esp/s3.json) | `esp32s3`、`esp32sim.s3`，GPIO8/9/38 | `c3-core/s3.wasm`、`c3-core/s3.rom`、`thermal-s3/temperature-led-s3.bin` |
| [双 C3](../../tests/esp/dual.json) | 两个独立的 `esp32c3` 实例，同为 `esp32sim` | C3 的 Wasm、ROM，另需 `c3-core/dual-gpio/tx.bin`、`c3-core/dual-gpio/rx.bin` |

旧宿主保留 `esp32sim` 作为共用标识，普通包仅注册 C3。S3 的虚拟端子编号用于模型内部映射。图上换绑要重新确认真实封装、端子和固件。

## 从编译产物装配

从 [index.ts](index.ts) 导入 `assembleEsp`。调用 `assembleEsp('C3', files)` 或 `assembleEsp('S3', files)`，每个输入包含相对路径 `name` 和 `Uint8Array` 类型的 `bytes`。返回应用名、供处理器启动的连续字节和可选的地址摘要。文件访问由调用方负责。

- 有清单时，先用 `parseEspManifest(name, bytes).files` 获取所需相对路径。传给装配器一份清单和它列出的所有文件。优先使用 `flasher_args.json`，缺少时用 `flash_args`。
- 无清单时，可传单个完整镜像，或同时传入引导程序、分区表与应用。三文件方式将分区表放在 `0x8000`，应用位置从唯一的应用分区读取。见[真实固件回放](../../tests/esp/flash-build.test.mjs)和[异常用例](../../tests/esp/flash-import.test.mjs)。

## 按地址写入

调用 `writeEspFlash(chip, files, base?)`，每项文件增加字节偏移 `offset`。主控面板经 `target.importer.flash` 取得默认行和写入方法。包含地址零的输入重建完整镜像。只更新分区时传入同一主控的已有 `Uint8Array`，按已校验分区表定位，返回新字节，不修改入参。应用更新会擦除该应用分区的旧尾部，数据写入只替换文件覆盖的范围。见[按地址烧录测试](../../tests/esp/flash-write.test.mjs)。

## 运行时 Flash

[处理器](c3.ts)通过可选的 `flashSnapshot()` 返回运行中 Flash 的独立副本，存储位置和主控身份由宿主决定。旧版 Wasm 没有该导出时不能读回 NVS。C3、S3 可按以下步骤在仓库的 `src/` 目录独立验证。

1. 准备固定版本的 `lab/c3-core/core.tar.gz`、两份 ROM、Rust 的 `wasm32-unknown-unknown` 目标和 ESP-IDF 5.5.6 环境。保留原有回归用的 Wasm。
2. 运行 `bash tests/esp/build-flash-snapshot.sh`。脚本在临时目录中编译，将可读回的内核和计数测试镜像写到 `lab/esp-flash-core/`。也可指定 `core` 或 `firmware` 单独构建。
3. 运行 `node --test --test-isolation=none tests/esp/flash-snapshot.test.mjs`。核对 NVS 计数递增、原始镜像不变和旧版兼容，缺资源的跳过项不计作通过。

常规集成构建优先校验并使用 `lab/esp-flash-core/`，调试构建有独立的资源选择。本机 Flash 的恢复和清除路径见[存储适配](../../extension/src/firmware-bank.ts)。

## 回放

使用 Node.js 24，在仓库的 `src/` 目录运行以下命令。

```sh
node --test --test-isolation=none tests/esp/esp.test.mjs
```

[测试](../../tests/esp/esp.test.mjs)从 [C3](../../tests/esp/c3.assets.json)、[S3](../../tests/esp/s3.assets.json)、[双主控](../../tests/esp/dual.assets.json)清单读取摘要。三份电路只包含合成接线。测试不依赖扩展目录、HTML 或网络。ROM 和固件需另行准备，仅在本地使用。缺少对应字节时该实验无法验证。[ESP 构建脚本](cpu/build.py)给出 Wasm 上游版本和构建步骤，ROM 与固件的来源和分发权限需单独核对。

- 两个温控实验分别运行各自的镜像。每步 200 ms，22.5 → 30 → 28 °C，每步均检查新增 SHT31 读数、GPIO、D1 电流及新产生的固件日志。错误架构或引擎被拒绝。
- 双 C3 的 U9 从 IO5 发送短、长脉冲。IC8 从 IO6 接收，IO7 跟随，IO4 指示长脉冲。两者通过 1 kΩ 串联电阻及 10 kΩ 下拉相连。360 µs 时只有 D3 亮，720 µs 时 D3、D7 均亮。另一会话断开 R1 后，发送端仍有脉冲，接收端两个灯始终熄灭。停止前一会话后，断线会话仍能独立推进。
- 计时按引擎的功能模型处理，当前多主控需同频。C3 和 S3 混用会被拒绝，测试结果不代表芯片实物时序或接线安全性。
