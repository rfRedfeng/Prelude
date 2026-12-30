# F429 课程 CPU

[上游 Thumb 解释器](https://github.com/danish9661/STM32F1-emulator/tree/1ac029b74482a3dd74ccddd6b42fd2a18dc96741) 的整数子集包含 M4 DSP 指令。本适配器在临时目录关闭指令融合，补充权限、异常栈、访存与取指检查。构建输入及 MIT 许可与 F103 共用，两个引擎分别生成 Wasm。每颗芯片使用独立的 Wasm 实例，外设、调度和引脚由[芯片装配器](../chip.ts)连接。

## 复测

从仓库的 `src/` 目录执行。需要 Node 24、Arm GNU 工具链与带 wasm32-unknown-unknown 目标的 Rust。可设置 CROSS_COMPILE 和 RUSTC。已有 lab/stm32-f1/hal/core.tgz 时无需联网，缺失时按 [F103 源码准备脚本](../../stm32f1/hal/sources.py)中 core 的固定提交和 SHA-256 准备。

```sh
python3 kernel/stm32f4/cpu/build.py
node tests/f429/cpu.test.mjs
```

构建输出在 lab/stm32-f4，包含 stm32f429.wasm 和 STM32-LICENSE。联测包固定摘要使用 rustc 1.101.0。测试现场编译[探针](../../../tests/f429/cpu.S)，包括双路有符号乘加 SMLAD、单步、SVC #22、嵌套中断、两套栈与无效镜像。SVC 由客户指令触发，入口从向量表第 11 项读取，测试在入口和返回时分别校验 IPSR、LR、栈帧和 PC。异常返回值按 [ST PM0214 第 2.3 节](https://www.st.com/resource/en/programming_manual/dm00046982-stm32-cortexm4-mcus-and-mpus-programming-manual-stmicroelectronics.pdf#page=44)处理。

## 接口

- 导入 bus.read(addr,width,retired) 和 bus.write(addr,width,value)，宽度以字节计。retired 为当前批次内该指令前已执行的指令数，供宿主在读取前推进到指令结束时刻。宿主为 0xe000ed08 返回 VTOR，默认 0x08000000。回调内禁止重入实例，异常留到返回后交给宿主处理。
- 从 memory 的 buffer() 地址复制主 Flash BIN，然后 boot(字节数)。本配置允许 1 MiB 镜像，取指限于实际载入区间。主 SRAM 从 0x20000000 至 0x2002ffff，初始 SP 允许指向 0x20030000，要求 8 字节对齐。禁止写 Flash，不映射 CCM。
- run(n) 最多执行 n 条指令，返回实际条数。run(1) 用于单步。MMIO、PRIMASK 更改、SVC、异常返回以及等待中断会提前让出。sleeping() 为 1 时 run 返回 0。宿主按外设时间调度 enter(irq)，使用 IRQ 编号，例如 SysTick 为 -1。
- pc() 给出偶地址。reg(0..15) 为 R0..R15，reg(16..20) 依次为 xPSR、CONTROL、MSP、PSP、PRIMASK。xPSR 调试值提供 NZCVQ、T 和 IPSR，省略 IT 状态。exception() 的低 9 位是 IPSR，第 16 位是 PRIMASK。peek(addr) 只读主 SRAM 单字节，范围外返回 -1，不触发外设。
- 芯片调试接口 debug.pc() 和 debug.accesses() 提供当前 PC 与最近一轮运行末条指令的 MMIO 读写副本。无外设访问时记录为空。固件直接读取 VTOR 会留下记录，异常入口的硬件查询不计入。读取调试数据不会推进时间。
- boot、enter、run 后检查 fault_code() 和 fault_addr()。故障锁存至下次 boot，run 返回 -1。故障码 1 至 6 依次表示镜像、取指、访存或权限、向量、异常栈或返回、指令不支持。JS 读取地址和寄存器可用 `>>> 0` 还原无符号值。
- 当前覆盖基本异常帧、线程模式 SVC、按宿主顺序注入中断，未实现完整 NVIC 优先级仲裁、Fault 升级、浮点帧、MPU、写 Flash、完整指令集或逐周期时序。异常检查失败会终止本次校验。
