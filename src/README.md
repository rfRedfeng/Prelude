# Prelude 源码与构建

[仓库首页](../README.md) · [三层架构](../docs/development/architecture.md) · [贡献流程](../CONTRIBUTING.md) · [组件来源与许可](../licenses/README.md)

以下命令从仓库根目录执行。建议使用 Linux 或 WSL，准备 Bash、Node.js 24.x（24.14 及以上）、Python 3.12、npm 和 GNU coreutils。`src/extension/package.json` 的 1.6.32 属于嘉立创 SDK。产品版本由[扩展清单](extension/extension.json)和[版本工具](tools/version.py)共同核对。

## 源码目录

| 位置 | 内容 |
| --- | --- |
| [extension](extension/) · [cli](cli/) · [tools](tools/) | EDA 扩展、命令行、MCP 与构建工具 |
| [core](core/) · [adapters](adapters/) | 共享电路、器件登记、信号采集与通信适配 |
| [kernel](kernel/README.md) · [sensor-sdk](sensor-sdk/) | MCU 执行内核与外设模型接口 |
| [service](service/) | 独立的 SensorSim 固件验证工具 |
| [examples](examples/) · [experiments](experiments/README.md) | 开发用固件与电路、独立适配实验 |
| [tests](tests/) · [verification](verification/) | 回归用例、测量与结果判定 |

要直接打开 EDA 工程，请到仓库根目录的 [examples](../examples/README.md)。要查看运行与调试步骤，请到[文档目录](../docs/README.md)。

## 源码验证

```bash
python3 src/tools/version.py
node src/cli/cosim.mjs --version
node src/cli/cosim.mjs capabilities
bash tools/check.sh
npm --prefix src/extension ci --ignore-scripts
npm --prefix src/extension run typecheck
```

要验证新器件的正常电路和断线行为，另装 Arm GNU 工具链、Rust 的 `wasm32-unknown-unknown` 目标及 curl，执行 `bash tools/accept.sh`。详见[CI 验收说明](../docs/validation/acceptance.md)。

## 固件与模型

安装扩展即可体验四个示例。开发者改动应用时可按[固件开发指南](../docs/guides/固件开发指南.md)重新编译。F103 的命令行按键灯还需按[主控说明](kernel/README.md)和 [HAL 构建](kernel/stm32f1/hal/README.md)准备开发资源，详见[命令行与 MCP](../docs/manual/headless.md)。内部 `bash tools/marketplace.sh compat` 另外需要[调试固件](tools/debug/README.md)中的 `f103cb`、`f411ce`、`classic`、`c6`、`soc-f407`、`cube-led` 和 `p4rev3` 七个 BIN。正式包有 94 项固定输入和 86 项运行资源，不含这些测试固件及四份旧 F429 课程固件。可选 C3 NVS 持久化测试在缺少 `src/lab/esp-flash-core/c3-nvs.bin` 时跳过。

## 从同版安装包恢复固定输入

取得同一版本的源码、`Prelude-v1.0.0.eext` 和 `SHA256SUMS`。对照校验文件核实安装包，将其放在仓库以外的位置。完成上面的 npm 安装后执行下列命令。恢复过程只读取 ZIP 内的资源字节，按源码中[固定的 SHA-256 清单](REBUILD-INPUTS.sha256)写入 `src/lab/`，不安装或执行扩展，也无需原版 SimulIDE。无需使用以往开发机的缓存。

```bash
python3 src/tools/prelude/prepare.py --eext ../Prelude-v1.0.0.eext
python3 src/tools/prelude/prepare.py
bash tools/marketplace.sh
python3 src/tools/prelude/prepare.py --verify-eext out/marketplace/Prelude-v1.0.0.eext
cmp ../Prelude-v1.0.0.eext out/marketplace/Prelude-v1.0.0.eext
```

`--verify-eext` 只检查 94 项固定输入是否在包中，`cmp` 才比较整个包。已有同名文件但内容不符时，恢复程序会停止。保留旧工作目录，换用同版干净检出。旧的集成测试包缺新输入，不能用它复原独立版。

## 从上游源码和公开对象重建

不依赖已有 EEXT 的路径会重新编译自维护的 Wasm、固件和适配层。ESP ROM 使用乐鑫提供的 ELF，esp-emulator 采用上游发布的指定版本 Wasm、JS 和模型。源码、补丁、第三方声明见[许可清单](../licenses/README.md)。上游二进制的哈希匹配只证明使用了同一输入，不代表从其内部源码重编。

使用独立的干净检出。引擎生成器会刷新 `src/kernel/stm32/machine/` 的 JS 和摘要文件。首次运行需访问 GitHub、npm 和 crates.io。实测环境包括 Rust 1.101.0、wasm-bindgen-cli 0.2.126、Arm GNU 13.2.1、ESP-IDF v5.5.6、Espressif GCC 14.2.0、esptool 4.13.0、cmake、Ninja、curl、patch 和 tar。ESP-IDF 需要 C3、S3、P4 三种目标与完整子模块。先按 [ESP-IDF 安装说明](https://docs.espressif.com/projects/esp-idf/en/v5.5.6/esp32/get-started/linux-macos-setup.html)激活相应环境。若 CMake 提示缺少 `ESP_ROM_ELF_DIR`，请重新执行该版本的 `export.sh`，检查该变量是否指向已安装的 ROM ELF 目录。这个变量用于生成 GDB 调试符号脚本，与引擎构建使用的 `ESP_ROM_DIR` 用途不同。

```bash
npm --prefix src/extension ci --ignore-scripts
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.126 --locked
bash src/tools/prelude/rebuild-engines.sh
bash src/tools/prelude/rebuild-firmware.sh
python3 src/tools/prelude/prepare.py
bash tools/marketplace.sh
```

| 步骤 | 输出与核对 |
| --- | --- |
| [获取固定版本](tools/prelude/prepare.py) | `--upstream` 获取 esp32sim、stm32-emu、两份 ST 寄存器描述、esp-emulator 和 ROM 归档。固定版本、下载地址和摘要写在脚本中。所有步骤保留在本地 |
| [引擎](tools/prelude/rebuild-engines.sh) | 另取 [STM32F1 内核、设备头文件、HAL 和 CMSIS](kernel/stm32f1/hal/sources.py)，编译 CPU、压缩 SVD、生成 F103/F429 固件及符号，核对 89 项。需要编译 P4 rev3 启动探针，探针留在实验目录 |
| [示例固件](tools/prelude/rebuild-firmware.sh) | 编译[三个 ESP32-C3 工程](../examples/prepare.py)、[F429 综合工程](../examples/04-Bus-Display/firmware/build.sh)、[三份通信示例](examples/mqtt-temperature/build.sh)及[三份附加示例](tools/prelude/firmware/build.sh)，共核对十个镜像 |
| [发布构建](../tools/marketplace.sh) | 从随源码提供的 02–04 工程[提取可编辑的图页布局](extension/config/example-layouts.mjs)，与本版入口和资源一起打包到 `out/marketplace/Prelude-v1.0.0.eext`。校验失败时先比对工具链与源码提交，保留原摘要作为定位依据 |

可用 `python3 src/tools/prelude/prepare.py --upstream --offline 归档目录` 从本地读取 `core.tar.gz`、`stm32.tgz`、`STM32F103.svd`、`STM32F407.svd`、`esp-emu-1.2.0-wasm.tar.gz` 和 `esp-rom-elfs-20260528.tar.gz`。该选项只控制这六份下载。完全离线重建引擎还要预先准备 `src/lab/stm32-f1/hal/` 下的 `core.tgz`、`device.tgz`、`driver.tgz`、`cmsis.tgz`、Cargo 与 npm 缓存、工具链和 SDK，设置 `CARGO_NET_OFFLINE=true`，将 `--offline 归档目录` 传给引擎脚本。

[发布流程](../docs/validation/releases.md) · [版本记录](../CHANGELOG.md)
