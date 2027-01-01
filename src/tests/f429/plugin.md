# STM32F429IGT6 插件联测

## 启用和构建

[插件装配入口](../../extension/src/processor-packages.ts)注册 F429 内核及完整封装。发行包仅包含本型号的三总线与 OLED 工程固件。双灯、故障和传感器程序是开发者本地夹具，需自行编译和导入。

按[构建说明](../../../docs/validation/releases.md)准备资源。需要覆盖本地导入及调试时，先在 `src` 目录执行 `bash examples/f429/build.sh`，再从仓库根目录执行 `bash tools/marketplace.sh`。没有本地夹具时不会跑这一组外部导入用例。核对打包内容和 CPU 的独立运行时，可在仓库根目录执行以下命令。

```sh
COSIM_EEXT="$PWD/out/marketplace/Prelude-v1.0.0.eext" node --test src/tests/f429/plugin.mjs
```

需要离线复核面板时，可在构建前设置 `COSIM_F429_CAPTURE=1`，保存手动导入固件的 `src/lab/stm32-f4/plugin-readings.json`。从 `src` 目录执行以下命令，保留本机摘要以防混用不同构建的快照。

```sh
sha256sum ../out/marketplace/Prelude-v1.0.0.eext lab/stm32-f4/{normal.bin,plugin-readings.json} > lab/stm32-f4/plugin-readings.sha256
python3 tests/f429/panel.py --eext ../out/marketplace/Prelude-v1.0.0.eext --readings lab/stm32-f4/plugin-readings.json
```

## 校验范围

- [模拟编辑器测试](../../extension/build/tests/package.test.mjs)加载实际打包入口，检查绑定面板只在启用时列出 `st.stm32f429igt6.lqfp176.v1`，同时复测 F103 温控灯。
- [合成 F429 图页](../../extension/build/tests/f429.mjs)用源库句柄保留完整符号。两组支路按[独立求解电路](../../examples/f429/circuit.json)接成 510 Ω、低电平点亮，PB0 对应 D7，PB1 对应 D3。通过菜单分别导入 `lab/stm32-f4/normal.bin` 和 `one-output.bin`，顶部启动后立即暂停，四次 10 µs 单步至 40 µs。前者仅 D3 亮，电流约 2.364 mA。后者 PB1 保持输入，两灯均灭。
- [原固件面板](../../extension/iframe/firmware.html)的调试验收通过菜单导入同一份 `normal.bin`，模拟宿主通过插件私有总线发送面板命令。先在 0 µs 核对复位向量和初始栈顶，确认未预读 SRAM，主动请求 0x20000040，再单步看 R1、R2 中的 12 和 34 相加，确认 R3 和 SRAM 的 0x20000040 都得到 46。地址从同次构建的 `normal.nm` 读取。运行至 `max_written` 观察 0x20002000 的最大值 91，再到 `alternate` 看该地址已被复制的字符串覆盖。内存窗口只读 SRAM，尝试查看外设地址不会产生额外总线访问。
- 逐条观察 GPIOB.ODR 的两次写入。值 2 和 1 分别对应 D7 和 D3 导通，调试快照只含本主控状态，另用图页读数核对这两个实际支路。到达停点时确认默认没有器件监视。再显式加入 D3 和 R2，指定 D3 电流与 R2 功率，切换标签后移除，指令数与时刻不变。执行 SVC #22 后核对异常号 11、SP 变化、栈中返回地址和异常返回。停止面板调试保留固件，随后顶部启动、暂停、指令单步和顶部停止复用该镜像。检查整个调试过程没有新增图纸写入。
- 确认面板没有练习固件列表或预设停点。使用同次构建的地址运行到指定 PC，更换固件后检查输入框已清空。
- [节点测试](plugin-nodes.test.mjs)核对 176 脚符号的未接控制器、传感器端子不占用矩阵节点，悬空电阻端仍参与求解。新增 128、129 和 512 个未知节点的分压链对照、受控源换行与 513 节点越界检查。反向接灯时也检查高阻阴极不会使预检工作点反复切换。
- [封包复验](plugin.mjs)核对引擎、许可、资源摘要，并直接执行 SVC #22 和 EXC_RETURN。插件的菜单、分析仪、串口及 MQTT 窗口仍由[通用成包检查](../lceda/package.test.mjs)复核。

上述自动化检查不覆盖 Windows 客户端的真实器件库匹配、在线工程保存或实物电流。
