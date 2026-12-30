# STM32 原版引擎与 Prelude 对照

开发包可离线运行这些测试。在源码根目录使用 Node.js 24，测试数据见本目录的 [fixtures.json](fixtures.json)。无需连接 Windows 客户端、编译工具链或开发服务器。

```sh
node tests/upstream/alternate/compare.mjs
node tests/upstream/alternate/clock.mjs
node tests/upstream/alternate/open-drain.mjs
node tests/upstream/alternate/cube-stock.mjs
node tests/upstream/cube/machine.test.mjs
```

- `compare.mjs` 依次执行原版 Wasm 和 Prelude 的 `bootMachine`。加 `--stock` 或 `--prelude` 可单独运行。可在命令末尾添加 `stm32f103c8 stm32f407` 只测这两项配置及相应上游固件。
- 第一组 54 项对应 [stm32-emu 固定版本](https://github.com/danish9661/stm32-emu/tree/f17ac92af57f3759c33c51e3f2dd080ded3f8971) 的全部配置，涵盖 18 个系列。F1 包含 F103C8、F103CB，F4 有 16 个配置。每个目标按自己的 SVD 和存储布局链接。检查复位向量、第一次单步、SRAM 标记、SysTick 计数、PA0 低高低输入及 PA5 输出。Prelude 另检查首条指令时刻前 1 ns 的状态，以及引脚模式和事件。两端比较首条指令后的 PC 和三次电平。每个目标的短程序不能证明其全部外设、封装、指令或 HAL 工程均兼容。
- 另两项使用 F407 上游原装固件，核对串口自检结果。gap10_dma 检查 DMA 寄存器配置，tim_deadtime_test 检查 TIM1 互补输出及死区。实际的 DMA 数据搬运另见 F103 HAL 测试。
- `clock.mjs` 运行 F103C8、F407 的 AHB 分频切换。先核对原版固件读回的 CFGR，再对比 Prelude 在 100 µs 时限和每 37 ns 调度下的时钟切换时刻、PC、执行量与存储内容。这些时刻来自上游指令计时模型，未校准实物芯片的流水线和总线延迟。
- `open-drain.mjs` 在全部 54 个上游配置中分别编译并运行 [PB6/PB7 固件](open-drain.c)。固件按 PB0/PB1 输入切换内部上拉输入、开漏拉低和开漏释放，直接读 IDR。测试先重现该上游版本将输出锁存值与外部输入按位或的缺陷，再要求 Prelude 在释放时读到外部拉低、拉低时保持低电平，且不会主动驱动高电平。引脚编号采用引擎的逻辑端口，未逐个验证实物封装引出和外接器件。
- `cube-stock.mjs` 直接用上游预编译的 Wasm 加载与 [CubeMX 回归](../cube/machine.test.mjs) 同一批镜像。检查 F103C8 初始化、GPIO、USART1、DMA1、TIM3 和 F411VE 按键灯序。原版 TIM3 只核对计数器和定时器模型的 250 µs 脉宽。PA6 波形由接入后的回归另测。两份结果均为独立内核测试，不含 EDA 原生客户端验收。

## 从源码重建测试输入

如需重编探针，准备 Python 3.11 及以上、Node.js 24、GNU Arm Embedded 工具链（含 arm-none-eabi-gcc 和 arm-none-eabi-objcopy）。将[固定提交的源码归档](https://codeload.github.com/danish9661/stm32-emu/tar.gz/f17ac92af57f3759c33c51e3f2dd080ded3f8971) 保存在 `lab/upstream/alternate/stm32.tgz`，或通过环境变量 `STM32_EMU_ARCHIVE` 指定归档路径。

```sh
python3 -B tests/upstream/alternate/build.py
```

脚本校验 SHA-256 `b57602100026376930772531a77039bde0c46a1556b6a9277fcd3c3896c99b09`，抽取所需文件，再用 [probe.c](probe.c)、[clock.c](clock.c)、[open-drain.c](open-drain.c) 和 [probe.ld](probe.ld) 生成测试镜像。工具链版本不同可能改变二进制摘要。原版上游的许可证位于 `lab/upstream/alternate/up/LICENSE`。测试优先使用归档中提取的 SVD，开发包直接解压 `lab/debug-engines` 中同源 SVD。ST 数据各自的许可声明保留在 XML 中。
