# K01 合成电路基线

这四份 JSON 固定了内核拆分前的合成 EDA 输入，供后续转换器与旧版使用同一组接线。它们不含用户图纸、固件或运行报告。

| 文件 | 对应的旧版场景 | 复核重点 |
| --- | --- | --- |
| [button.json](button.json) | `schematic('button')` | 按键输入与 LED 极性 |
| [thermal.json](thermal.json) | `schematic('thermal')` | SHT31 供电、地址与 I²C 上拉 |
| [thermal-switch.json](thermal-switch.json) | `schematic('thermal', { series: true })` | SDA 串联跳线和开关，远端独立上拉 |
| [wire.json](wire.json) | `schematic('hal-wire')` | 仅保留总线和上拉，外部对端在运行时接入 |

## 如何复核

在仓库的 `src/` 目录用 Node.js 24 运行[接线测试](../../../tests/baseline/circuit.test.mjs)，无需构建固件或打开 EDA。

```sh
node --test --test-isolation=none tests/baseline/circuit.test.mjs
```

测试先用 `installF103()` 注册主控，再将 JSON 的三个字段传给 [`convert(symbols, components, wires)`](../../../extension/src/board.ts)，设 `board.pinSimulation = true`，调用 [`solve`](../../../extension/src/circuit.ts) 核对直流工作点。测试直接读取固定文件，无需重新生成图元。

- `symbols` 记录符号实例与引脚坐标。这里的 `uid` 与位号 `ref` 恰好相同，关联元件时使用 `uid`。坐标仅用于构造测试图元。
- `components[uid].props` 给出位号、型号和适用的参数。`pinInfoMap[脚号].net` 给出网络，因此 `wires` 为空。空字符串表示该脚没有外部连线，每个空脚在转换时单独处理。
- 下文用 `U1.15` 表示 U1 的封装第 15 脚。JSON 里的脚号是字符串，主控端子编号用于 `board.gpio` 和求解器的驱动位掩码。

## 主控与公共负载

U1 为 STM32F103C8T6。第 1、7、9、24、36、48 脚接 `3V3`，第 8、23、35、44、47 脚接 `GND`。其余脚仅按下表接线。

| 场景 | 封装脚 | 名称 | 端子编号 | 网络 |
| --- | --- | --- | ---: | --- |
| 全部 | U1.15 | PA5 | 5 | LIGHT |
| button | U1.10 | PA0 | 0 | KEY |
| 其余三个 | U1.42 | PB6 | 22 | SCL |
| 其余三个 | U1.43 | PB7 | 23 | SDA |

`LIGHT` 经 R1（330 Ω）到 `ANODE`，接 D1.2（A，阳极），D1.1（K，阴极）接地。静态测试手动将 PA5 驱高。按教学模型，输出电阻 30 Ω，LED 压降 2 V、动态电阻 10 Ω，正向电流约为 `(3.3 − 2) / (30 + 330 + 10) × 1000 = 3.514 mA`。互换两脚网络后电流为零。

## 场景差异

- **button** 中 SW1.1 接 `3V3`，SW1.3 接 `KEY`。R2（10 kΩ）将 `KEY` 下拉至地，闭合时 PA0 从低变高。两个开关模型都将 1、2 脚和 3、4 脚分别内部连接，2、4 脚没有外部连线，闭合时连通 1、3 脚。
- **三个 I²C 场景** 中 R2、R3 各为 10 kΩ，分别将 `SDA`、`SCL` 上拉至 `3V3`。wire 没有 U2，静态测试只验证主控和总线接线。
- **thermal 和 thermal-switch** 中 U2 为 SHT31，U2.2（ADDR）接地，地址为 `0x44`。U2.4 接 `SCL`，U2.5 接 `3V3`，U2.8 接地，3、6、7、9 脚留空。thermal 的 U2.1 直连 `SDA`。
- **thermal-switch** 的数据线按 `SDA → R4（0 Ω）→ JUMPER → SW2.1 / SW2.3 → REMOTE → U2.1` 接线。R5（10 kΩ）将 `REMOTE` 上拉至 `3V3`。保留三个网络名，便于复核开关两侧的连接。接线诊断会列出穿过开关的候选路径。测试将 PB7 拉低，按 R5.1 到 R5.2 的方向测算电流，断开时约为零，闭合时约为 −0.328 mA。

这些检查覆盖静态连接和直流模型。固件响应、I²C 事务与硬件实测需要分别验证。
