# STM32F429IGT6 插件联测

## 启用和构建

[插件装配入口](../../extension/src/processor-packages.ts)通过 `installF429()` 注册 `stm32f4.course` 和 176 脚器件。联测构建显式设置 `COSIM_F429=1`，编译和打包须使用相同选项。未启用时，原集成版和普通版都不需要 F429 Wasm。[资源配置](../../extension/config/runtime.ts)会核对 CPU 与 MIT 许可的 SHA-256。联测包提供四份自编示例固件，可在原主控固件面板选择，仍可通过菜单自行导入 BIN。

先按[本地集成构建要求](../../../CONTRIBUTING.md)准备 Node 24、扩展依赖、上游电气内核和回退包、现有 F103/C3/S3 及示例资源。还需[课程 CPU 工具链](../../kernel/stm32f4/cpu/README.md)。从仓库的 `src/` 目录运行以下命令。

```sh
python3 kernel/stm32f4/cpu/build.py
bash examples/f429/build.sh
bash examples/f429/sensor/build.sh
node --test --test-isolation=none tests/f429/cpu.test.mjs tests/f429/plugin-nodes.test.mjs
bash tests/f429/plugin.sh
```

[联测脚本](plugin.sh)按本地 lab 目录约定查找资源，也可通过 `COSIM_SIMULIDE_DIR`、`COSIM_SIMULIDE_ENTRY` 和 `COSIM_SIMULIDE_ROLLBACK` 指定绝对路径。脚本在临时副本中分别构建原集成版和 F429 联测版。通过检查后仅将后者复制到 `extension/build/dist/EDA-Cosim-v0.0.0-F429.eext` 并输出本次摘要。重建会更新这份同名联测包。脚本不会安装插件、切换图页或访问在线工程。

仅在需要离线复核面板显示时运行 `COSIM_F429_CAPTURE=1 bash tests/f429/plugin.sh`。脚本在本地 `lab/stm32-f4/` 更新手动导入的 `plugin-readings.json`、选择内置示例的 `plugin-demo.json` 和摘要 `plugin-readings.sha256`。两组快照都包含就绪、复位、SVC 前和异常入口，手动导入版另存添加灯、并列监视灯和电阻、移除灯及停止时刻。文件含运行记录和时间，留在本机。

已安装 Python Playwright 和本机 Chromium 时，可继续检验[原面板](panel.py)与两组对应的采样。脚本核对安装包与采样摘要，通过模拟编辑器消息总线在 350 × 495 和 292 × 315 窗口中操作包内固件面板，检查内置示例切换到本地文件会清除预设地址。可选的截图参数保存包内原面板的离线复测画面。主图为内置示例，文件名附加 `-gpio` 和 `-watch` 的两张图分别记录同一自备 BIN 在同一停点只选 PB1 和手动监视 D3、R2 的结果。

```bash
python3 tests/f429/panel.py \
    --eext extension/build/dist/EDA-Cosim-v0.0.0-F429.eext \
    --readings lab/stm32-f4/plugin-readings.json \
    --screenshot lab/stm32-f4/plugin-panel.png
```

仅复核现有候选包时可以运行以下命令。此步骤直接从压缩包加载 Wasm，不重新构建或模拟图页。

```sh
COSIM_EEXT="$PWD/extension/build/dist/EDA-Cosim-v0.0.0-F429.eext" \
  node --test --test-isolation=none tests/lceda/package.test.mjs tests/f429/plugin.mjs
```

## 校验范围

- [模拟编辑器测试](../../extension/build/tests/package.test.mjs)加载实际打包入口，检查绑定面板只在启用时列出 `st.stm32f429igt6.lqfp176.v1`，同时复测 F103 温控灯。
- [合成 F429 图页](../../extension/build/tests/f429.mjs)用源库句柄保留完整符号。两组支路按[独立求解电路](../../examples/f429/circuit.json)接成 510 Ω、低电平点亮，PB0 对应 D7，PB1 对应 D3。通过菜单分别导入 `lab/stm32-f4/normal.bin` 和 `one-output.bin`，顶部启动后立即暂停，四次 10 µs 单步至 40 µs。前者仅 D3 亮，电流约 2.364 mA。后者 PB1 保持输入，两灯均灭。
- [原固件面板](../../extension/iframe/firmware.html)的调试验收通过菜单导入同一份 `normal.bin`，模拟宿主通过插件私有总线发送面板命令。先在 0 µs 核对复位向量和初始栈顶，确认未预读 SRAM，主动请求 0x20000040，再单步看 R1、R2 中的 12 和 34 相加，确认 R3 和 SRAM 的 0x20000040 都得到 46。地址从同次构建的 `normal.nm` 读取。运行至 `max_written` 观察 0x20002000 的最大值 91，再到 `alternate` 看该地址已被复制的字符串覆盖。内存窗口只读 SRAM，尝试查看外设地址不会产生额外总线访问。
- 逐条观察 GPIOB.ODR 的两次写入。值 2 和 1 分别对应 D7 和 D3 导通，调试快照只含本主控状态，另用图页读数核对这两个实际支路。到达停点时确认默认没有器件监视。再显式加入 D3 和 R2，指定 D3 电流与 R2 功率，切换标签后移除，指令数与时刻不变。执行 SVC #22 后核对异常号 11、SP 变化、栈中返回地址和异常返回。停止面板调试保留固件，随后顶部启动、暂停、指令单步和顶部停止复用该镜像。检查整个调试过程没有新增图纸写入。
- 关闭模拟文件选择器，直接选内置正常示例，核对其 SVC 停点与符号表一致。重新从 0 µs 启动，运行至该地址，指令计数和双灯电流须与手动导入的版本相同。再换两个反例，漏配 PB1 时 D3 灭，破坏 R4 时 D3 仍亮但 R4 已清零。手动导入的镜像和外接 SHT31 示例均不套用混编停点。成包检查逐一比对四份内置固件与本机构建的文件，双灯图仅检查 SHT31 示例可选，传感器另用[正确接线](../../examples/f429/sensor/README.md)验收。
- [节点测试](plugin-nodes.test.mjs)核对 176 脚符号的未接控制器、传感器端子不占用矩阵节点，悬空电阻端仍参与求解。实际未知节点超过 128 个仍会报错。反向接灯时也检查高阻阴极不会使预检工作点反复切换。
- [封包复验](plugin.mjs)核对引擎、许可、资源摘要，并直接执行 SVC #22 和 EXC_RETURN。原集成版的菜单、分析仪、串口及 MQTT 窗口仍由[通用成包检查](../lceda/package.test.mjs)复核。

这些结论来自离线模拟宿主。尚未验证 Windows 客户端的真实器件库匹配、多单元符号、在线工程保存或实物电流。此包沿用本地 SimulIDE 集成版身份，仅供本机联测。
