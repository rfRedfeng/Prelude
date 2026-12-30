# C51 对接实验 · 经典 8051 按键灯

**结论**　编译好的 SDCC MCS-51 固件已在独立 Wasm 处理器上运行。按键经共享电路求解改变 MCU 的输入电平，固件据此改变输出，灯的电流随接线和限流电阻变化。该模型仅在此实验中显式装配。现有 CLI、MCP 和嘉立创插件的默认能力清单不含 8051。

## 复现

在项目根目录运行。参考环境为 GNU/Linux、Bash、Node.js 24.14、SDCC 4.2.0、Clang 和 LLD 18.1.3。需安装 MCS-51 头文件与运行库，确保 `clang` 能找到 `wasm-ld`。若只有带版本号的命令，可用 `CC=clang-18 bash experiments/c51/build.sh`。

```bash
bash experiments/c51/build.sh
node --test --test-isolation=none experiments/c51/acceptance.test.mjs
```

[构建脚本](build.sh)首次用 curl 获取[固定提交的 emu8051](https://github.com/jarikomppa/emu8051/tree/5dc681275151c4a5d7b85ec9ff4ceb1b25abd5a8)。可预置归档到 `lab/c51-research/emu.tgz` 后离线重建。脚本核对 SHA-256，编译 CPU 和[示例固件](button.c)，在该本地目录生成 `cpu.wasm`、`button.ihx` 和 `assets.sha256`。每次构建会重写这三份产物，测试只读并核对摘要。上游为 Jari Komppa 的 MIT 版本，保留压缩包中的 LICENSE 和源码版权声明，分别存为 EMU8051-LICENSE、EMU8051-NOTICE。此次未分发任何上游归档或二进制。

## 核对电路与固件

1. [实验装配器与判据](acceptance.test.mjs)创建注册环境，安装无源器件和[处理器组件](processor.mjs)，调用[公共会话 API](../../core/api/README.md)。实际使用 [CircuitIR v1 按键灯](button.json)。
2. 虚拟端口号按 `8 × 端口号 + 位号` 排列，P1.0 对应 8，P2.0 对应 16。端子序号仅用于虚拟构件。SW1 将 P1.0 接地，3.3 V 经 R1、D1 串联到 P2.0，输出低时灌电流点亮。
3. [Wasm 桥](bridge.c)分离端口锁存值与求解后的引脚采样。锁存变化时立即让出执行权，待电路求解后再继续。每颗 CPU 拥有独立 Wasm 实例，仿真按 12 MHz、12T 建模，每微秒一个机器周期，属于功能计时。

| 仿真时间 µs | 操作 | P1.0 | P2.0 | D1 实测 mA |
| ---: | --- | --- | --- | ---: |
| 1500 | 完成启动，按键松开 | 高 | 高 | 0 |
| 1600 | 按下，330 Ω | 低 | 低 | 3.514 |
| 1700 | 保持按下，改为 1 kΩ | 低 | 低 | 1.250 |
| 1800 | 松开 | 高 | 高 | 0 |

2026-12-29 复验 8 项通过。整段和分段推进结果一致。只将 SW1.B 错接时，预期验收失败，首个偏差为 1600 µs 的 P1.0，恢复后重新通过。两会话互不影响，P0 释放且无外部上拉的探针报告悬空。另测断供、5 V、摘要不符、HEX 校验错误与地址重叠、取指落入未加载地址、MOVX 访问外部 RAM 及开启中断，均按预期拦截。

另用短指令构造 IHX 并通过同一装配器复现三类故障。

- 沿实际执行的 PC，按 [Keil 操作码表](https://www.keil.com/support/man/docs/is51/is51_opcodes.asp)核对指令所有字节是否已加载。缺少 `MOV P1,#data` 的立即数、缺少跳转偏移或 `MOVC` 读表落入空洞均以错误码 9 停止。允许跳过未加载的地址。保留操作码 A5h 以错误码 10 停止。
- 直接寻址和位寻址仅允许内部低 128 字节 RAM 及 ACC、B、PSW、SP、DPL、DPH、P0～P3。执行到读写 8Eh、SBUF、TMOD 或中断控制位时以错误码 8 停止。立即数和跳过的数据不触发拦截。
- 外部按键把 P1.0 拉低期间，`ORL P1,#02h` 读输出锁存器，`MOV C,P1.0` 读实际引脚。松开后 P1.0 重回高电平，灯电流回到 0 mA。

可另外安装 [Debian emu8051](https://packages.debian.org/bookworm/emu8051)，执行 `bash experiments/c51/crosscheck.sh`。本机用该项目的独立 GPL 命令行程序 2.0.1 执行同一份 IHX，直接改变 P1 寄存器，P2 依次为 FF、FE、FF。此项仅对照固件逻辑。它与前述 MIT 内核同名，来自不同项目，不参与 Wasm 构建。

## 适用范围与下一步

- [SDCC 手册](https://sdcc.sourceforge.net/doc/sdccman.pdf#page=38)说明 `--out-fmt-ihx` 输出 Intel HEX。[Keil OH51](https://www.keil.com/products/c51/oh51.asp)能将绝对 OMF51 对象转换为 Intel HEX。本实验仅接受[标准记录](https://www.keil.com/support/docs/1584/default.htm)中 00 数据与 01 结束两种类型，支持乱序、不重叠、从复位地址 0 启动的 64 KiB 地址空间。HEX 不能证明芯片型号。未测试真实 Keil 工程，不接收 OMF51、跨存储区或扩展地址记录。
- 按 [80C51 硬件说明](https://community.nxp.com/pwmxy87654/attachments/pwmxy87654/52136tkb-board/130/1/80C51%20Family%20Hardware%20Description.pdf#page=5)区分锁存器与输入。P0 使用开漏近似，P1～P3 写 1 时释放并弱上拉。沿用[共享引脚模型](../../core/solver/pin-channel.ts)的 30 Ω 驱动和 45 kΩ 上拉，未模拟瞬态强上拉。默认 3.3 V。真实封装、5 V、复位电路、晶振、外部总线与模拟精度未验证。
- 上游核支持的功能多于本实验。这里只验证了 128 字节内部 RAM 配置下的轮询 GPIO 程序。外部 RAM 访问、未支持的 SFR 访问及取指缺字节会终止实验。未逐条验证所有操作码的运行语义。未证明 1T、6T、STC 专用外设、定时器、串口或中断时序可用。
- 建议先用同一接线和判据对照 Keil OH51 生成的 HEX，补 P0 外接上拉、按键消抖和定时器中断实验，再按具体芯片区分时钟、供电和 SFR。正式注册前须把[命令行资源检查](../../cli/input.mjs)中的固件后缀限制与目标声明对齐，同步检查 MCP 和图页导入路径，避免将 HEX 当作裸 BIN。实板与教学开发板分开验收。
