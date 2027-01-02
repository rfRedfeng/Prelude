# 串口组件与离线回放

[串口驱动](uart.ts)把连接器接到共用的 [8N1 收发器](../../core/devices/uart-wire.ts)和[电气模型](../../core/devices/serial-device.ts)。`prelude.com-uart.v1` 与 `prelude.mqtt-uart.v1` 都声明 VDD、GND、RX、TX。RX 接收主控发送的字节，TX 驱动主控接收脚。默认不打开物理串口、不连接代理服务器。AT 回放只重放串口对端的字节，无法证明 MQTT 服务可用。

在已注册主控和被测器件的环境里，按 UID 注入输入序列。将下列代码加入宿主装配脚本，示例中的 J1 是测试图的串口连接器。

```ts
import { installUart } from './adapters/transport/uart.ts';

installUart(models, drivers, new Map([['J1', {
  baud: 115200,
  replay: [
    { atUs: 610000, bytes: [49, 13, 10] },
    { atUs: 680000, bytes: [48, 13, 10] },
  ],
}]]));
const app = createAssembler({ models, drivers });
```

- `atUs` 是绝对仿真微秒，按非降序排列。每帧 1～1024 字节。帧到期进入发送队列，等待线路空闲。上电先留一位空闲电平。
- 无回放且无宿主授权时，可以用 `session.setInput({ uid: 'J1', name: 'byte', value: 49 })` 逐字节输入。
- `session.observe().devices.J1` 给出收发计数、错误数、已解码字节 `received`、开始发送的帧 `transmitted` 和待入队帧数 `remainingFrames`。时间戳 `tick / ticksPerUs` 换算为微秒。开始发送与完整发出之间有 8N1 传输延迟。接收最多保留 8192 字节，发送最多保留 1024 帧。若 `truncated` 为真，应报告观测不完整。
- 真实连接由可信宿主逐次授权。第四参数按 UID 提供与模型匹配的 `{ profile, open }` 工厂，工厂在安装时接收排队回调，返回 `{ receive, stop }`。只有宿主负责地址、认证、实际 I/O 和授权时限。禁止与回放混用。停止后旧回调不再接收字节。图纸和回放 JSON 不提供地址、令牌或可执行代码。
- 从预检到打开端点期间，保持该 UID 对应的授权对象和 `open` 函数不变。装配器会在打开前再次检查，期间新增、撤销或替换授权均需重新装配。运行中的端点需要宿主主动停止会话才能断开。

## 离线复验

按[串口温控固件](../../examples/mqtt-temperature/README.md)准备 `lab/mqtt-thermal/{text,at}.bin`，并准备 `lab/c3-core/{c3.wasm,c3.rom}`。在仓库的 `src/` 目录运行。

```sh
node --test --test-isolation=none tests/esp/transport.test.mjs
```

[测试](../../tests/esp/transport.test.mjs)包含双向 00/FF、分步重放、跨会话隔离、模拟宿主释放和编译后的 C3 示例。温控电路用 GPIO4 发送、GPIO3 接收。核对温度上行、亮灭、状态回复，并断开连接器 TX 验证灯控失效。所有对端均为进程内模型。
