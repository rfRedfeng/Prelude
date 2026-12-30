# 引脚测量与回放

[SHT31 驱动](../devices/sht31.ts)通过 `installSht31(models, drivers)` 安装到指定的[装配器](../api/README.md)。每次启动新建实例，只通过引脚电平和开漏驱动交换数据。接收地址应答与获得完整读数分别观察。通用两端子设备只需提供 PinDevice，避免依赖传感器或分析仪的内部状态。

[记录器](recorder.ts)只读取求解后的网络电压。先调用 `begin(clips)`，选择参考地和 D0～D3，调用 `request(ms)` 后在创建会话时传入 `{ recorder }`。每行依次是绝对皮秒时刻和相对参考地的四路伏特值，未观测或浮空保留 null。先确认片段完成且未截断，再按片段 ID、块序号取样。设备停止后仍可读已完成的片段。[纯解码函数](decode.mjs)按阈值从波形解析 I²C、UART 或 SPI，不读取固件事件。

按 [K01](../../README.md#固件与模型) 构建 HAL，在仓库的 `src/` 目录运行 `bash tests/measurement/standalone.sh`。隔离目录没有插件、HTML 或工程图元。[完整示例](../../tests/measurement/replay.test.mjs)复用 K01 判据，在同一仿真时刻比对整段和四段的读数增量、I²C1 错误中断、支路电流、端口和接收字节，并比较接入分析仪前后的结果。只覆盖已建模功能，不能由此推断真实总线的时序余量。
