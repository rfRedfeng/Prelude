# SensorSim

**让 AI 根据器件资料和接线编写板描述，再运行 ESP32 固件，用仿真证据检查通信。**

SensorSim 将 AI 编程代理的板卡配置和排查能力接到本地仿真流程。AI 负责选用现有 WebAssembly（Wasm）器件模型、编写 `board.json` 和组织测试，esp-emu 运行固件镜像并记录外设交互，SensorSim 按协议规则生成可复查的 JSON 和 Markdown 报告。整套流程可以在没有实物传感器的环境中完成。

## 一键验证与配套集成

在源码根目录执行以下命令。需要 Python 3.9+、Bash 和本机回环 TCP。首次安装从官方发布页获取 esp-emu 1.2.0 和示例包，校验 SHA-256 后写入缺少的文件。支持 Linux x86_64、Linux ARM64 和 Apple Silicon，当前集成验证环境为 Linux x86_64。

```bash
python3 tools/setup.py
bash bin/sensorsim verify
```

离线安装可执行 `python3 tools/setup.py --offline /path/to/archives`，目录中放下文列出的两个原始压缩包。已存在且内容不同的文件需先人工核对。

`verify` 自动运行 SHT31 正常通信、SDA 错线和温度变化三个场景。错线必须由接线检查明确检出，模拟器崩溃不会被当成预期故障。每轮在当前目录下新建 `out/verify-*/`，生成汇总 `summary.json` 和每个场景的独立报告。所有场景符合预期时退出码为 0。原始错线报告保留 `fail`。

### 接入自己的产品

对只有一个 I²C 模型的板卡，追加 `--wrong-sda 7` 可在独立目录复制模型并生成 SDA 接 GPIO7 的故障对照。选取芯片支持、固件未使用的引脚。

从任意工程调用工具包，传入实际板描述和合并固件。省略 `--scenario` 时只跑基线。带场景时再独立运行一次，要求基线及场景都通过。可用 `--output` 指向产品的本地测试目录。

```bash
bash "$KIT/bin/sensorsim" verify --chip esp32c3 \
  --board "$BOARD" --firmware "$MERGED_BIN" \
  --scenario "$SCENARIO" --output ./out
```

[温度场景](examples/sensor/temperature.json)中的每步包含板描述里的器件名 `part`、模型支持的输入 `input` 和固件随后应打印的文本片段 `expect`。使用能区分前后状态的文本。多步按顺序执行，在整个运行窗口内等待输出，较慢固件可增加 `--timeout`。通用控制接口能确认命令收取，模型是否真正响应还需结合独特的输出判据确认。

### 分发 AI Skill

从源码执行 `python3 tools/package.py` 生成 `out/sensorsim-skill.zip`。解压后，将整个 `sensorsim/` 目录放入目标助手的技能目录。压缩包内已有 SKILL.md、CLI 和示例配置。在解压目录执行前面的安装与验证命令即可。分发包只包含源码和文本配置，模拟器、模型和固件由安装命令获取。将 `KIT` 指向解压后的 `sensorsim/` 目录。

## AI Skills 工作流

[SensorSim Skill](skills/sensorsim/SKILL.md) 指导助手识别工程、选择模型、部署测试和修复复测。[AI 使用契约](AGENTS.md) 定义了检查和汇报规则。在能读取仓库、编辑文件和执行终端命令的 AI 编程助手中，给出目标芯片、合并固件镜像、器件型号和 GPIO 接线。器件地址或接线不明确时，先确认缺失信息。

1. **生成板描述**。从 [示例](examples/) 选用匹配的器件模型，按 [板描述 Schema](schemas/board.schema.json) 把器件引脚映射为芯片 GPIO。
2. **预检并执行**。用 `check` 检查配置，用 `run` 运行真实固件镜像。查看器件是否挂载、总线配置是否匹配，以及固件是否实际产生了通信。
3. **基于证据汇报**。用 `report` 生成原始报告，按 `verdict` 和 `checks[].detail` 汇报。遇到模型未加载、运行超时或证据缺失，保留 `fail` 或 `unknown`。
4. **用对照定位问题**。固定固件、模型和芯片，每次只改一项接线或配置，再比较两份报告。例如把 SHT31 的 SDA 从 GPIO5 改到 GPIO7，核对报告是否识别出错线。

完成下方依赖准备后，可以把这段任务交给 AI 助手。

> 读取 `AGENTS.md`。用 ESP32-C3 和仓库里的 SHT31 示例，分别验证 SDA 接 GPIO5 和 GPIO7 的情况。两次使用同一固件和模型，依次执行 `check`、`run`、`report`。根据原始报告给出两次结论和具体判据。

需要接入新器件时，按 [模型接入流程](AGENTS.md#五加一个新器件的流程) 优先复用官方模型，按需要接入寄存器响应或新的 Wasm 行为模型，并先完成自检。

## 快速开始

以下步骤以 Linux x86_64 或同架构的 WSL 为例。准备 Bash、Python 3 和 `tar`，并在项目根目录执行命令。SensorSim 使用 Python 标准库，无需安装 Python 第三方包。

### 1. 准备模拟器和示例文件

在 [esp-emu v1.2.0 官方发布页](https://github.com/espressif/esp-emulator/releases/tag/v1.2.0) 下载以下文件。下载时可以对照 [官方 SHA-256](https://github.com/espressif/esp-emulator/releases/expanded_assets/v1.2.0)。Linux ARM64 和 Apple Silicon 可在同一发布页选择对应模拟器包。

| 文件 | 用途 |
| --- | --- |
| `esp-emu-1.2.0-x86_64-unknown-linux-gnu.tar.gz` | Linux x86_64 模拟器，解压后使用其中的 `esp-emu` |
| `esp-emu-1.2.0-examples.tar.gz` | 示例固件和器件模型，解压后找到含有 `sensor/` 的目录 |

将下方两个变量替换为本机解压后的实际路径。保留本仓库中的 `board.json`，只从上游示例包取固件和模型。

```bash
emulator_bin='/path/to/extracted/esp-emu'
examples_dir='/path/to/extracted/examples'

mkdir -p emu/v1.2.0
install -m 0755 "$emulator_bin" emu/v1.2.0/esp-emu

cp "$examples_dir/sensor/sht31.wasm" \
   "$examples_dir/sensor/i2c_sensor-esp32c3.bin" examples/sensor/
cp "$examples_dir/sensor/sht31.wasm" examples/sensor-wrongpin/

emu/v1.2.0/esp-emu --version
```

已经在 `PATH` 中安装 esp-emu 的用户也可以直接使用它。SensorSim 优先查找项目 `emu/` 下可执行的版本，使用前请确认实际选中的是 v1.2.0。

### 2. 跑 SHT31 I²C 示例

```bash
bash bin/sensorsim check --board examples/sensor/board.json
bash bin/sensorsim run \
  --board examples/sensor/board.json \
  --firmware examples/sensor/i2c_sensor-esp32c3.bin \
  --chip esp32c3 --timeout 15 --name sht31
bash bin/sensorsim report out/sht31
```

先确认 `run` 成功结束，再打开 `out/sht31/report.md`。对接其他工具可读取 `out/sht31/report.json`，其中包含总体结论和每项检查的依据。总体结论为 `pass` 时，`report` 返回退出码 `0`，`fail` 和 `unknown` 都返回 `1`。

### 3. 对比错线场景

用同一份固件，将板描述换成把 SDA 从 GPIO5 改到 GPIO7 的版本。预期静态预检通过，运行后的报告出现 `wiring.never_used`，总体结论为 `fail`。

```bash
bash bin/sensorsim check --board examples/sensor-wrongpin/board.json
bash bin/sensorsim run \
  --board examples/sensor-wrongpin/board.json \
  --firmware examples/sensor/i2c_sensor-esp32c3.bin \
  --chip esp32c3 --timeout 15 --name sht31-wrongpin
bash bin/sensorsim report out/sht31-wrongpin
```

## 示例与支持范围

| 示例 | 接口 | 可查看的结果 |
| --- | --- | --- |
| [SHT31](examples/sensor/) | I²C | 请求与应答配对、ACK/NACK、读写参数和事务间隔 |
| [SHT31 错接 SDA](examples/sensor-wrongpin/) | I²C | 板描述与固件 GPIO 映射不匹配时的诊断 |
| [MH-Z19B](examples/co2/) | UART | 固件发送帧的定长校验和。缺少字节级时间戳时，波特率项为 `unknown` |
| [按键](examples/button/) | GPIO | GPIO 边沿和驱动事件计数 |
| [TMP123](examples/thermometer/) | SPI | 上游器件联调示例，SPI 专项判定待实现 |

Modbus RTU 的现有规则检查发送帧的 CRC16。项目以事务、串口字节批次和 GPIO 事件为观测粒度。位级时序、事务往返延迟、硬件电气特性和无线 Mesh 验证超出当前范围。见[判定规则](docs/判定规则.md)。

## 使用自己的板卡和固件

1. 准备与目标芯片匹配的合并烧录镜像。ESP-IDF 项目可用 `idf.py merge-bin -o merged_flash.bin`，镜像应包含启动所需的内容。
2. 参考 [板描述 Schema](schemas/board.schema.json) 和[示例](examples/sensor/board.json) 编写 `board.json`。器件引脚名区分大小写，值填芯片 GPIO 编号。将器件模型放在板描述可引用的位置。
3. 先运行 `check` 做基础预检，再运行 `run` 和 `report`。预检检查 GPIO 范围、重复占用以及部分地址冲突，器件实际挂载和总线交互由运行结果确认。
4. 为每次运行使用不同的 `--name`。报告元数据含固件和板描述的本地路径，`out/` 中的原始记录仅供本地排查。

进一步开发可参考[项目架构](PROJECT.md)与[开源发布与完善计划](docs/开源发布与完善计划.md)。

## 许可证

SensorSim 的源码及文档采用 [MIT 许可证](LICENSE)。示例固件、器件模型和模拟器从 [Espressif esp-emulator](https://github.com/espressif/esp-emulator/tree/v1.2.0) 获取，遵循上游许可。
