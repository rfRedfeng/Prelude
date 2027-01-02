# CircuitIR v1 电路输入

用同一个电路文件描述电气连接。组件向注册环境声明端子和能力，[装配器](index.ts)按指定环境把连接映射为求解器所需的引脚、支路和供电。装配过程不启动固件，也不依赖图页或文件系统。

## 先看按键灯

打开 [button.json](examples/button.json)。SW1 闭合后把 KEY 拉到电源，U1 的 PA0 读取 KEY，PA5 接 LIGHT，经 R1、D1 到地。把 R1 的 `ohms` 从 330 改为 1000 即可比较负载。下面是该支路的两个实例。

```json
[
  { "uid": "R1", "ref": "R1", "profile": "generic.resistor", "version": 1, "terminals": { "P": "LIGHT", "N": "ANODE" }, "ohms": 330 },
  { "uid": "D1", "ref": "D1", "profile": "xinglight.green", "version": 1, "terminals": { "K": "GND", "A": "ANODE" } }
]
```

| 字段 | 规则 |
| --- | --- |
| `version` | 顶层固定为 1。各实例的版本须匹配注册的模型。 |
| `supply` | `power`、`ground` 指定电源网与参考地，`volts` 单位 V。当前支持单电源 3.0～3.6 V，装配后映射到 3V3 和 GND。保留 +3V3、3.3V、+3.3V 作为 3V3 别名。改用自定义电源名时，保留名称不能再拿来表示别的网络。 |
| `parts` | 引脚仿真至少需要一个主控。实例 `uid` 唯一，`ref` 仅用于显示。由 `profile` 在传入环境中选择已注册模型。 |
| `terminals` | 键取模型端子角色，值为非空网名或 `null`。同名网络相连，每个 `null` 各自悬空。所有模型端子都要声明。F103 的三个 VDD 分别为 VDD、VDD2、VDD3。模型若声明重复角色，则用 `角色#模型脚号` 区分。 |
| 参数 | 纯数值。电阻 `ohms` 单位 Ω，允许 0 Ω 跳线。电容 `farads` 单位 F。NPN 增益 `beta` 无量纲。 |
| 器件限值 | `maxVolts` 为模型端子之间允许的最大电压绝对值，单位 V。可测的芯片回流通路可填 `maxReverseMa`，单位 mA，留空只记录。供电模型的 `power.allowReverse` 决定是否能吸收回馈，默认关闭。网络标记和电源符号不设耐压。 |
| `omitted` | 显式列出按开路处理的未建模项，每项保留 `uid` 和 `ref`。装配结果会给出警告。验收目标依赖这些器件时缺少有效证据。 |

[嘉立创适配器](../../adapters/lceda/circuit/index.ts)的 `fromBoard(board, models)` 返回 `circuit` 和 `sources`。后者按 UID 记录图元、坐标和原脚号，留在图纸侧。例如 U1 的电路端子是 PA5，在该封装为 15 脚，装配器从目标声明得出 GPIO 编号 5。固件、资源、测试动作与判据另行传递。

## 装配与复核

从仓库的 `src/` 目录用 Node.js 24 执行。只装入按键灯需要的组件。

```sh
node --input-type=module <<'JS'
import circuit from './core/circuit/examples/button.json' with { type: 'json' };
import { createEnvironment, installPassives } from './core/registry/index.ts';
import { installF103 } from './kernel/stm32f1/hal/index.ts';
import { assembleCircuit } from './core/circuit/index.ts';

const models = createEnvironment();
installPassives(models);
installF103(models);
const { board, electrical } = assembleCircuit(circuit, models);
console.log(board.mcu.uid, Object.fromEntries(board.gpio), electrical.vdd);
JS
```

应看到 U1、0 接 KEY、5 接 LIGHT，以及 3.3 V。仅校验用 `validateCircuit(input, models)`，失败时捕获 `CircuitError` 的 `code`、`path` 和 `message`。例如 U1 第 36 个模型脚断供会在 `U1.nets[36]` 报 `supply_pin`。拓扑检查可以沿 0 Ω 和开关查找供电，瞬态网络仍保留各支路及端点。

其他样本有 [SHT31 温控](examples/thermal.json)、[SDA 串联跳线和开关](examples/thermal-switch.json)和[外接两端子设备的主控电路](examples/wire.json)。前两者还需注册 SHT31，见[独立测试](../../tests/circuit/circuit.test.mjs)。最后一项在运行时由宿主接入对端。

```sh
node --test --test-isolation=none tests/circuit/circuit.test.mjs
node --test --test-isolation=none tests/circuit/lceda.test.mjs
```

第一组测试可在不含扩展的目录运行。第二组使用[固定合成图元](../../examples/baseline/circuits/README.md)，分别通过原转换器和确认电阻模型的绑定入口，比对四份手写输入、GPIO、支路与物理脚映射。
