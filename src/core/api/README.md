# 无宿主的会话装配

[公共入口](index.ts)使用 [CircuitIR](../circuit/README.md) 和[独立注册环境](../registry/README.md)。每个环境自行选择器件、固件目标和处理器。每个会话持有自己的时钟、CPU、求解器、外设和采样状态。入口把可信实现装入环境，电路文件只能引用已装配的组件和资源。

1. 用 `createEnvironment()` 新建注册表，调用 `installPassives(models)` 和芯片包的安装函数。引擎通过 `PinPort` 读取电平。模型与驱动按需安装，未安装的器件会在预检时报错。
2. 用 `createAssembler({models, drivers, solver})` 创建装配器。默认是[节点求解器](../solver/index.ts)。drivers 按 profile 选择驱动，validate 检查接线，install 把每个实例接入[外设总线](../runtime/peripherals.ts)。外部引脚设备也可通过 session 选项 pinDevices 接入。
3. 实验包含 circuit、firmware 和 asset。固件绑定项为 `{ uid, target, engine, asset }`。asset 回调由宿主提供，只接收逻辑 ID。建议用 createAssetReader 锁定摘要。[启动装配](../runtime/boot.ts)检查全部绑定并处理部分失败。
4. `await app.validate(experiment)` 预检资源和接线。用 `await app.createSession(experiment, options)` 启动，输入为 `{uid, name, value}`。closed 表示触点，ohms 表示非零可调电阻，其他输入由对应组件接收。
5. `advanceTo(us, {maxEvents, cancelled})` 以绝对整数微秒为目标，拒绝倒退、停滞或越界。超预算或取消会释放会话。输入在下一次推进时求解。observe 只读最近一次稳定状态，端口电压单位为 V，电流单位为 mA，悬空与零电压可区分。主控端口按实例 UID 和端子编号索引。运行结束在 finally 调用 stop，重复调用安全。

## 区分引脚和支路

`observe().controllers[uid].ports[io].ma` 为引脚流出电流，灌电流为负。电阻读数在同一份快照的 `loads`，含运行时阻值 `r`。其他器件支路在 `branches`。以 `uid` 和 `path` 定位，`drop` 和 `ma` 沿同一参考方向，[功率](../measurement/power.ts) `mw` 为两者乘积，浮空时为 null。原有 `currentsMA` 只提供 LED 模型结果。并联负载下，一条支路的读数无法代表整个引脚。参见[测量判据](../../../docs/reference/verification/README.md#按测量对象写判据)。

## 可选的单步调试

具备调试能力的单主控会话可用 `stepInstruction(uid)` 前进到下一条指令或更早的片内事件。返回仿真时刻、实际执行条数与该步 MMIO 访问记录。等待中断或先遇到时钟切换时，执行条数可能为零。`runToPC(uid, address, maxSteps)` 在执行给定 PC 的指令前停下，预算为 1～100000 步，须核对返回的 reached。预算耗尽仍可继续检查现场。

`observe([{ uid: 'U1', address: 0x20000040, bytes: 4 }])` 读取小端主 SRAM、引脚和电流，寄存器快照位于 `controllers.U1.registers`。读取调试快照不会触发外设读清标志。一次最多 64 项，各项为 1、2 或 4 字节。见[同一会话采样](../../tests/f429/trace.mjs)与[运行到符号位置](../../tests/f429/assembly.test.mjs)。

## 复查

先按 [K01 构建说明](../../README.md#固件与模型)准备固件和 Wasm，再在仓库的 `src/` 目录运行以下命令。

```bash
bash tests/runtime/standalone.sh
node --test --test-isolation=none tests/runtime/*.test.mjs
```

[隔离脚本](../../tests/runtime/standalone.sh)只复制所需模块、资源和判据，不复制图元、传感器定义或插件。[会话测试](../../tests/runtime/session.test.mjs)将按键动作交给两种处理器，比较同一电路在各个时刻的电流、端口和换阻结果，并验证并存会话及取消。插件使用同一[调度实现](../runtime/engine.ts)，窗口刷新预算、亮度换算及图页编号保留在宿主。
