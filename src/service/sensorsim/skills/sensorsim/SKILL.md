---
name: sensorsim
description: 在 ESP32 或 ESP-IDF 项目中用 SensorSim 和 esp-emu 验证外设驱动、生成虚拟接线、注入传感器输入、排查 I²C 或 UART 通信并复测固件。适用于无实物板的固件验证和回归请求。
---

# SensorSim 外设验证

将含本文件的目录记作 `KIT`。若其中没有 `bin/sensorsim`，使用该目录上两级的 SensorSim 源码根目录。以下命令从目标固件工程执行，传入绝对路径。验证代理可读写的固件项目，不需要烧录或访问真实设备。

## 识别工程与准备

1. 读目标项目的协作说明、顶层 CMakeLists、sdkconfig、构建目录的 flasher_args.json 和当前板型的引脚宏。跟踪实际启用的驱动初始化，确认芯片、总线、地址、引脚和预期响应。将固件中的配置与原理图或用户指定的接线独立核对，避免用相同的错误生成对照。存在多种硬件版本时先确认目标。
2. 优先使用项目的构建命令。已有 ESP-IDF 环境时可执行 `idf.py build` 后执行 `idf.py merge-bin -o merged_flash.bin`。核对实际输出路径与目标芯片。只有 app 镜像时说明缺失的启动文件。
3. 参考 KIT 下的 AGENTS.md、schemas/board.schema.json 和 examples。缺少依赖时运行 `python3 "$KIT/tools/setup.py"` 或追加 `--offline "$ARCHIVES"`。用现成模型前核对引脚名和地址。新器件先查上游，再考虑寄存器应答，行为模型需先写入、读回和比对；自检失败明确标注「模型未通过自检」并排除该模型。
4. 在项目的本地输出目录生成板描述，按器件引脚名映射 GPIO。将所需模型复制到板描述旁。保留现有板配置。缺乏接线依据时注明假设。

## 执行与修复

- 自测工具链用 `bash "$KIT/bin/sensorsim" verify`。验证用户固件用下方命令，替换实际参数。输出在当前工程的 out/verify-* 下，必要时用 --output 选择本地暂存位置。

```bash
bash "$KIT/bin/sensorsim" verify --chip "$CHIP" --board "$BOARD" --firmware "$MERGED_BIN"
```

- 动态输入追加 `--scenario "$SCENARIO"`。参考 KIT 中的 examples/sensor/temperature.json。每一步写器件实例名、上游模型支持的 input 和能区分新旧状态的固件输出片段 expect。温度变化不等于报警功能成立，需观察真正的报警与恢复信号。
- 单个 I²C 模型可追加 `--wrong-sda 7` 自动测试错线，先确认该引脚可用且未被使用。多器件需要验证错线时，复制板描述到另一目录并复制同一模型，只改变一处 GPIO。使用 AGENTS.md 中的 check、run、report 单独执行反例。核对具体失败项，启动失败不能算检测到错线。
- 查看每个原始 report.json 的 verdict、checks 和对应 meta.json。按原文引用相关 checks[].detail，给出证据路径。缺少可判证据时说明 unknown。仿真仅覆盖协议和可观测行为，位级时序交给实物测试。
- 用户要求修复时，定位驱动、接线或环境问题，修正有证据支持的问题，重新编译并复跑相同用例。保持输入、断言、模拟器版本一致，比较固件摘要及前后判据。若问题重复出现且无新证据，停止并说明缺少什么。保留原始记录在本地，公开材料只用合成示例。
