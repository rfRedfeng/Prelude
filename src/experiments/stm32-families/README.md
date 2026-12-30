# STM32F4 与 STM32C5 教学适配实验

2026-12-29 选取 STM32F401RE 和 STM32C562RE 两个具体目标。两份裸机固件分别在 Cortex-M4 和 Cortex-M33 指令模型上执行，能通过 PA0 读取求解得到的按键电平、驱动 PA5，并观测 LED 电流。**目前属于独立实验**。默认 CLI、MCP 和嘉立创扩展均未安装这两个目标。未运行完整 HAL、HAL2、Nucleo 板级系统或真实样机，不能推断周期精度和外设兼容性。

配套阿波罗 F429 的课程另有[调试和双灯小实验](../../examples/f429/README.md)。它复用这里的工具链和链接脚本，独立运行 `course/check.sh`，未将 F401RE 镜像当作 F429 固件。

## 从仓库的 `src/` 目录复验

最小检查使用 Bash、Node.js 24.14、Arm GNU GCC 13.2.1 和 binutils 2.42。将 `arm-none-eabi-gcc`、`arm-none-eabi-objcopy`、`arm-none-eabi-readelf` 加入 PATH。复用现有 F103 闭环时需先按[基准说明](../../README.md#固件与模型)构建 HAL Wasm。默认命令只测试编译和跨型号拒绝。

```bash
bash experiments/stm32-families/check.sh
```

要实际执行两个 GPIO 固件，还需要 Python 3 与独立的 [Unicorn 2.1.4](https://pypi.org/project/unicorn/2.1.4/) CPU 库。以下命令适用于本次实测的 Linux x86-64、CPython 3.12，外部依赖仅安装到临时目录。其他平台需另行核对 wheel 和 SHA-256。

```bash
(
  set -eu
  d=$(mktemp -d)
  trap 'rm -rf -- "$d"' EXIT
  echo 'unicorn==2.1.4 --hash=sha256:9d6e6dea140560de4ebd8446661f7ef84a357d428c14a3ef09dacd306ec8c239' > "$d/requirements.txt"
  python3 -m pip install --target "$d/pkg" --no-deps --only-binary :all: --require-hashes -r "$d/requirements.txt"
  PYTHONPATH="$d/pkg" bash experiments/stm32-families/check.sh --gpio
)
```

若已在本机的 `lab/stm32-family-research/pkg` 缓存同版本依赖，可直接执行 `PYTHONPATH="$PWD/lab/stm32-family-research/pkg" bash experiments/stm32-families/check.sh --gpio`。默认命令不会自行加载该目录。

[引擎源码的 COPYING](https://github.com/unicorn-engine/unicorn/blob/2.1.4/COPYING)列出 GPLv2。下载的 Python wheel 元数据同时含 BSD 字段，不能据此替代对其中原生库的审查。本实验通过独立进程调用本机依赖，不随安装包分发库、固件或 ST 源文件。任何产品集成都应另行复核构建、授权和分发条件。

## 两个实验分别证明什么

**跨目标拒绝。** [构建脚本](check.sh)使用[相同源代码](probe.c)和[链接布局](flash.ld)编译七份探针。[验证程序](check.mjs)核对 F103 的向量检查、独立入口预检和故障报告。

| 条件 | 实测 |
| --- | --- |
| M3、M4、M33 三份空循环，共用 4 KiB RAM 链接布局 | ELF 架构依次为 v7、v7E-M、v8-M.mainline。剥去 ELF 后，三份裸 BIN 字节完全相同，均为 12 字节 |
| 按各系列完整 RAM 末端设置栈顶 | F401RE 为 `0x20018000`，C562RE 为 `0x20020000`。超出 F103 的 20 KiB 范围，向量检查拒绝 |
| 在 F103 图上明确声明 F401RE 或 C562RE 目标 | 独立入口拒绝目标不匹配 |
| 栈顶位于 `0x20001000`，错误声明为 F103 | 预检能通过。执行中首次访问各自的 GPIO 时钟寄存器时，F103 HAL 引擎中止，结果均为 `unverified` |

裸 BIN 的栈顶、复位向量及长度只能判断结构是否允许。即使资源摘要一致，也无法据此推断目标型号。建议保留从编译配置生成的料号、CPU、内存布局、入口和镜像摘要，能取得 ELF 时附架构属性。未命中已实现寄存器应报错并保留地址。

**真实指令与电气反馈。** [实验装配器](gpio.mjs)按 3.3 V、10 kΩ 下拉、开关、限流电阻和 LED 组成合成直流网络。复用 [PinChannel](../../core/solver/pin-channel.ts) 和 [Network](../../core/solver/network.ts)，求解后将 PA0 电平送入[外部 CPU 进程](cpu.py)。CPU 从镜像读取栈顶和复位入口，在对应的 Unicorn CPU 上执行真实机器码。只对本例用到的时钟使能、GPIOA MODER、IDR 和 BSRR 做最小读写建模。BSRR 写值决定 PA5 的高低，再由默认 30 Ω 驱动和 LED 模型求解带载电流。上电未驱动的 PA5 单独检查为悬空。

| 目标与接线 | 松开 330 Ω | 按下 330 Ω | 保持按下换 1 kΩ | 松开 1 kΩ |
| --- | ---: | ---: | ---: | ---: |
| F401RE 正常 | 0 | 3.514 | 1.250 | 0 |
| F401RE 错接 | 0 | 0 | 0 | 0 |
| C562RE 正常 | 0 | 3.514 | 1.250 | 0 |
| C562RE 错接 | 0 | 0 | 0 | 0 |

表中单位为 mA。错接只把开关输出从 KEY 接到 BROKEN，PA0 仍由下拉保持低。每组连续运行四步，每步给 CPU 128 条指令，检查有多次读写且末两次输出稳定。未将指令条数换算为仿真时间，未测传播延迟或边沿。GPIO 模型初始值只用于该探针，不能替代真实寄存器复位状态。此接线为合成电路，未沿用开发板板载按钮和 LED 的引脚定义。

## 型号依据和后续装配

| 选项 | STM32F401RE | STM32C562RE |
| --- | --- | --- |
| 官方资料和候选教学板 | [器件](https://www.st.com/en/microcontrollers-microprocessors/stm32f401re.html) · [NUCLEO-F401RE](https://www.st.com/en/evaluation-tools/nucleo-f401re.html) | [器件](https://www.st.com/en/microcontrollers-microprocessors/stm32c562re.html) · [NUCLEO-C562RE](https://www.st.com/en/evaluation-tools/nucleo-c562re.html) |
| 内核与存储 | Cortex-M4，512 KiB Flash、96 KiB SRAM。[RM0368 Rev 6](https://www.st.com/resource/en/reference_manual/rm0368-stm32f401xbc-and-stm32f401xde-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) | Cortex-M33，512 KiB Flash、两块 64 KiB SRAM。[RM0522 Rev 1](https://www.st.com/resource/en/reference_manual/rm0522-stm32c5xxx-series-advanced-armbased-32bit-mcus-stmicroelectronics.pdf#page=98) · [链接脚本](https://github.com/STMicroelectronics/stm32c5xx-dfp/blob/0f4640515bd60a107839681241a209918fb0a797/Source/Templates/gcc/linker/stm32c562xe_flash.ld) |
| 时钟与 GPIOA 地址 | [STM32F401xE 头文件](https://github.com/STMicroelectronics/cmsis-device-f4/blob/8c79dcf2f1d866d139a5d66240083ae6194b6dd1/Include/stm32f401xe.h) 中 AHB1ENR 为 `0x40023830`，端口基址 `0x40020000` | [STM32C562xx 头文件](https://github.com/STMicroelectronics/stm32c5xx-dfp/blob/0f4640515bd60a107839681241a209918fb0a797/Include/stm32c562xx.h) 中 AHB2ENR 为 `0x44020C8C`，端口基址 `0x42020000` |
| 后续固件验证来源 | [STM32CubeF4](https://github.com/STMicroelectronics/STM32CubeF4) 的 CMSIS、HAL 和 LL | [STM32CubeC5](https://www.st.com/en/embedded-software/stm32cubec5.html) 的设备包、HAL2 和 LL |

F401RE 与 C562RE 作为架构对照，F103 维持已有入门基线。使用指定阿波罗板的课程优先考虑 F429。两个包独立提供封装脚号、供电、启动布局、时钟、复用和中断定义。电气求解和激励判据共用，实际模型按目标显式注册。

1. 先锁定两种芯片的封装与工具链，补齐 Cortex-M4、M33 后端的 [TimedChip](../../kernel/port.ts) 和引脚接口。现有 [F103 CPU 构建](../../kernel/stm32f1/hal/cpu.rs)固定 64 KiB Flash、20 KiB RAM 且关闭 DSP，不能只换器件名。独立 CPU 进程还需评估浏览器部署、事件同步和分发条件。
2. 在同一装配器中验证启动、异常访问、输入回读、输出带载、错线、复接和实例隔离。通过之后再按各系列手册加入 RCC、SysTick、NVIC、UART、定时器和 I²C，逐项对照真实编译的 HAL 或 HAL2 示例。FPU、DSP、DMA 与其他未实现能力须明确报错或标为未验证。
3. 使用公开电路对齐仿真时刻、输入摘要和停机证据。CLI、Prelude MCP 与嘉立创插件各自运行，另验 Windows 原生 ERC、启停和仪器。最后按具体开发板手册改为板载按键与 LED 接线，在实物上测量对照。
