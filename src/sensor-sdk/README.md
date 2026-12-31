# EDA-Cosim 器件与协议注册接口 v1

手动编写和 Agent 生成使用同一份 UTF-8 JSON。一个型号一份定义，一个图上实例一份独立状态。此目录可独立使用。0.9.0 本地集成版复用注册表、型号定义和节点求解，执行驱动随插件打包。新增型号的接入步骤见[器件与协议扩展指南](../../docs/development/architecture.md)。协议示例的离线测试不能证明相应外设已可在专业版运行。宿主可直接打包浏览器入口 [platform.mjs](platform.mjs)，无需启动外部服务。命令行用 Node.js 24 进行离线设计和测试。

## 引脚台架

[pinLab](pin-lab.mjs) 用于先核对原图和副本，再将每个实例的端子接入[共享时间线](timeline.mjs)。`kit.registry.registerEndpoint(driver, factory)` 在本地注册可信工厂，和事务驱动分开。实例提供 `prepare(ns)` 及 `commit(ns, volts, milliamps)`，可选 `dispose()`。同一时刻收集全部驱动后统一求解，电流正方向为流出端口。台架支持电阻负载与有限内阻的输出，可另传求解器。

[双实例用例](pin-lab.test.mjs)包含错网、同型芯片、独立镜像复制和异常释放。该用例使用测试端点。运行 C3 真实指令见[插件处理器测试](../extension/build/tests/processors.test.mjs)。两条验证路径的证据分别记录。

## 统一注册

每个工作区创建一个 `platform()`。内置能力和扩展走同一套注册方法，ID 在各表内唯一。平台启动时加载[协议包](builtins.mjs)和[基础器件包](components.mjs)，具体型号表初始为空。注册不访问编辑器，也不启动固件。可执行实现由宿主审核和打包，手写和 Agent 生成的器件定义只引用 ID。

| 接口 | 注册内容 | 例子 |
|---|---|---|
| `registry.registerProtocol(id, spec)` | 参数字段、必需端口、请求解码、可选响应编码和规则校验 | Modbus RTU 复用 RS-485 |
| `registry.registerCategory(id, spec)` | 共有端口、默认视图和可选校验 | MCU、传感器、开关、按键、LED、电阻、电容 |
| `registry.registerDriver(id, factory)` | 每个图上实例单独创建的行为实现 | 触点状态、支路电流转亮度、固件后端 |
| `registry.registerView(id, spec)` | 图上放置策略和动作处理 | 原库符号、触点、灯体 |
| `kit.register(definition)` | 校验后调用 registerDevice 登记具体型号 | [按键](examples/button.json)、[主控](examples/esp32c3.binding.json)、[传感器](examples/sht31.binding.json) |

用 `kit.registry.list('protocol')` 查询能力。新增可信实现后，通过 `kit.schema()` 给编辑器和 Agent 提供该工作区的契约。仅用现有协议设计新型号时只需增加 JSON。注册全新协议与类型的示例如下。[回归用例](sdk.test.mjs)包含完整的自定义仪表、图上事件和响应断言。

```js
import {platform} from './sensor-sdk/platform.mjs';
const kit = platform();
kit.registry
  .registerProtocol('lab-bus', {
    fields: {channel: {type:'integer', minimum:1, maximum:4}},
    ports: ['SDA', 'SCL'],
    decode: (bus, event) => event.channel === bus.channel ? event.request : null,
    encode: (bus, bytes) => [42, ...bytes],
  })
  .registerView('dial', {
    plan: () => ({mode:'original'}),
    action: (model, event) => model.transact(event),
  })
  .registerCategory('meter', {ports:['VDD','GND'], view:'dial'});
// temperature 是 examples/i2c.json 的解析结果
kit.register({...temperature, id:'lab.meter', category:'meter', bus:{kind:'lab-bus',channel:3}});
kit.bench('lab.meter').transact({channel:3, request:[0]}); // reply [42,8,202]
```

协议字段使用 [spec.mjs](spec.mjs) 实现的有限类型。总线字段均为必填，kind 由注册 ID 确定。解码返回字节数组或 null。图上视图描述交互意图，实际宿主负责原生事件订阅与动效。脚位模式 `bus.kind = pins` 供无通信协议的器件及 MCU 使用。button 用 Down 和 Up，switch 用 Checked 布尔值。led 接收 currentMA，resistor 和 capacitor 在 stamp 时提供两端网络及 ohms 或 farads，需另接求解器。主控和 SHT31 例子只声明绑定，固件执行需要对应宿主后端。只有宿主收到明确启动操作后才能运行固件。

## 设计一个器件

1. 复制 [I²C 温度示例](examples/i2c.json) 和[请求样例](examples/i2c.steps.json)，或选下表中的对应协议。让 JSON 编辑器或 Agent 读取 [JSON Schema](sensor.schema.json)。复制到别处时调整文件里的 `$schema` 相对路径。运行时不加载该地址。
2. 修改 `id`、`match`、`pins`。填入厂商、完整型号、封装和可选立创编号。`number` 是实体脚号字符串，`label` 是原图脚名，`role` 是逻辑端口。完整列出所有引脚，包含电源、地和未接脚。同名脚给不同的角色名。厂商别名和网络 ID 由调用方先归一化。
3. 在 `bus` 指定协议，在 `inputs` 定义外界可设置的量、单位、默认值和范围。在 `rules` 描述命令与返回字节。示例是自行定义的虚拟器件，协议帧和数值换算需按照目标手册修改。
4. 先运行定义校验和协议测试。再从实际原理图读取源器件，交给 `plan`。宿主须在独立仿真图上放置原器件、恢复接线，并将实际回读值交给 `attach`。不得把计划对象直接当成已放置证据。

在仓库的 `src/` 目录执行以下命令。解压的独立包也以含 sensor-sdk 的目录为工作目录。

```sh
node sensor-sdk/cli.mjs list sensor-sdk/examples/button.json
node sensor-sdk/cli.mjs verify sensor-sdk/examples/button.json sensor-sdk/examples/button.diagram.json
node sensor-sdk/cli.mjs validate sensor-sdk/examples/i2c.json
node sensor-sdk/cli.mjs run sensor-sdk/examples/i2c.json sensor-sdk/examples/i2c.steps.json
node sensor-sdk/cli.mjs identify sensor-sdk/examples/i2c.json sensor-sdk/examples/diagram.json
node sensor-sdk/cli.mjs plan sensor-sdk/examples/i2c.json sensor-sdk/examples/diagram.json
node sensor-sdk/cli.mjs verify sensor-sdk/examples/i2c.json sensor-sdk/examples/diagram.json
```

示例第一次读数为 22.5 ℃，回复 [8,202]，即 2250。设置 30.5 ℃ 后回复 [11,234]，即 3050。可修改输入并复跑。运行 `bash sensor-sdk/check.sh` 可验证所有示例。

## Agent 调用

- `list [定义或定义数组]` 返回本次调用注册的五类 ID，退出后不写入全局配置。verify 还可使用 action 将动作发给图上交互处理器。
- `schema` 输出结构契约，`validate <定义>` 进行结构和语义检查。定义文件或场景文件其中之一可用 `-` 从标准输入读取。直接取 [sensor.schema.json](sensor.schema.json) 可避免解析外层结果。
- `run <定义> <步骤>` 在独立测试台执行。步骤为 `steps` 数组，操作有 `set`、`transact`、`reset`。设置值须在范围内。reset 只重置协议状态，保留环境值。
- `identify <定义或定义数组> <场景>` 按料号或厂商和完整型号找候选，再检查封装和引脚。identified 表示唯一匹配，review 需处理冲突或多候选，unknown 表示缺模型。识别不启动固件。
- `plan <定义> <场景>` 输出位号、器件和符号引用、原点、旋转、镜像及每个脚的锚点和网络。`verify <定义> <场景>` 先核对图页快照，再执行步骤。输入字段见[合成图页样例](examples/diagram.json)。两个命令均不会编辑 EDA。
- 成功返回 `{"ok":true,"data":...}`，错误返回 `{"ok":false,"error":"..."}` 并以非零代码退出。调用成功只说明接口执行完成。核对每次事务的 `status` 和字节。matched 为命中规则，ignored 为地址、选择、模式或帧检查未匹配，unsupported 为未定义命令。后两项不提供虚构读数。
- 至少安排正确命令、错误地址或片选、输入变化、恢复和错线对照。记录证据层级。transaction 只覆盖字节事务，snapshot 只增加图页快照核验，requires-driver 表示需要宿主驱动。固件验收还须独立核对总线读写和固件实际结果。

## 协议适配边界

| 模板 | 端口和事务输入 | 当前处理 |
|---|---|---|
| [I²C](examples/i2c.json) | SDA、SCL，address | 7 位常规地址，request 为写字节，空数组可表示读。可用状态保存寄存器指针 |
| [SPI](examples/spi.json) | SCK、MOSI、MISO、CS，mode、order、selected | 核对模式、位序和片选，按命令返回字节。片选有效电平由宿主转换 |
| [UART](examples/mqtt-uart.binding.json) | RX、TX，baud、format | 核对串口帧参数。串口 MQTT 连接器另需 VDD、GND 和宿主驱动。独立 SDK 可校验器件声明，收发波形与 MQTT 会话由扩展处理 |
| [RS-485](examples/rs485.json) | A、B，baud、format | 原始串行帧。宿主负责收发器方向、差分线路和分帧 |
| [Modbus RTU](examples/modbus-rtu.json) | A、B，baud、format、完整 RTU 帧 | 以 RS-485 为传输配置。核对站号和 CRC，支持精确配置的 03、04 读寄存器请求。规则写 PDU，回包自动附站号和 CRC |
| [1-Wire](examples/1-wire.json) | DQ，rom | 已寻址实例的命令。ROM 为 16 位十六进制标识，未实现搜索、ROM 校验或时隙 |
| [自定义单线](examples/single-wire.json) | DATA，profile | 按命名配置路由解码后的消息，lowUs、highUs 为适配器元数据，未按脉宽采样 |
| 自定义总线 | bus.kind 为 custom，并给出 profile 和 ports 数组 | 宿主自行解帧，按 profile 路由字节。可复用规则引擎 |

传感器定义还须包含 VDD 和 GND。当前只检查关键脚非空和网络不重合。电压、电源极性、外部上拉、总线仲裁、同址冲突、寄生供电和位级时序需要额外的电路检查。重复地脚可用其他不同角色表示，额外同名功能须另行校验。

协议资料见 [NXP I²C 规范](https://www.nxp.com/docs/en/user-guide/UM10204.pdf)、[Analog Devices SPI 介绍](https://www.analog.com/en/resources/analog-dialogue/articles/introduction-to-spi-interface.html)、[Modbus 串行线路规范](https://www.modbus.org/docs/Modbus_over_serial_line_V1.pdf)和 [1-Wire 软件通信](https://www.analog.com/en/resources/technical-articles/1wire-communication-through-software.html)。

## 规则与扩展驱动

request 是精确匹配的字节数组。可选 state 默认为 idle。命中后 next 指定下一状态，省略则保持。以下是写指针再读的两条规则。

```json
[
  {"state":"idle","request":[16],"reply":[],"next":"readTemp"},
  {"state":"readTemp","request":[],"reply":[{"input":"temperature","format":"i16be","scale":100,"offset":0}],"next":"idle"}
]
```

回复可混合常量字节与输入字段。按 Math.round(value × scale + offset) 换算后编码。支持 u8、i8、u16be、i16be、u16le、i16le。定义阶段检查极值溢出、重复规则、不可达状态和无效端口。每个请求和响应最多 256 字节。

复杂芯片可用 `driver` 替代 `rules`。[九脚 SHT31 示例](examples/sht31.binding.json)仅引用驱动 ID。宿主通过 `kit.registry.registerDriver(driverId, factory)` 注册受信任实现。factory 接收定义副本和放置计划，返回 set、transact、reset 和可选的同步 dispose。驱动缺失即拒绝挂载。定义不能携带可执行代码或任意模块路径。SHT31 的地址脚和实际接线另行核对。独立包不包含第三方模型及测试固件。

## 在图上绑定和使用

```js
import {platform} from './sensor-sdk/platform.mjs';
const kit = platform();
kit.register(definition);
const layout = kit.plan(source);
const page = kit.page(simulationSheetId);
// 宿主依据 layout 放置原库器件及导线，然后读取目标图页得到 placed。
page.attach(source, placed);
const instance = page.select(placed.primitiveId);
instance.set('temperature', 30.5);
const result = instance.transact({address: 72, request: [0]});
page.clear();
```

原图区分 sheet 和 uid。仿真页通过 primitiveId 选择实例。点 U12 只应修改 U12 的环境，不影响同型号 U13。放置后逐脚核对坐标、方向、网络和器件身份。导线网络名可能重编，须先用端点关联表归一为同一组网络 ID。跨图页、改线或换型时先 clear，使旧实例引用失效，然后重新生成计划。图页回读和模型注册需要分别核实。当前 SDK 不会在客户端自动创建图元，也不会替代官方求解器。
