# ESP32-C3 串口温控实验固件

在 ESP-IDF 5.5.6 环境运行 `bash examples/mqtt-temperature/build.sh`，产生三个可导入的合并镜像，默认放在仓库的 `lab/mqtt-thermal`，可用环境变量 `COSIM_UART_DIR` 修改。构建插件时会核对镜像摘要。修改示例后也可直接用主控面板导入新镜像。

| 镜像 | 图上连接器模式 | 主控发送 | 串口接收示例 |
| --- | --- | --- | --- |
| at.bin | AT 指令 | 订阅、发布和状态回报 | `+MQTTSUBRECV:0,"lab/01/led",1,1` |
| map.bin | 字段映射 | `T=22.50`、`LED=1` | `LED=1` |
| text.bin | 文本透传或 UART-COM | `22.50` | `1` |

在 [main/main.c](main/main.c) 设置引脚、地址、波特率与 AT 主题。仿真主控使用 UART1，GPIO4 发送，GPIO3 接收。SHT31 在 GPIO5/6，LED 在 GPIO7。固件只通过串口收发文本，不需要 Wi-Fi 或 MQTT 客户端。详见[接线与联调](../../../docs/reference/mqtt.md)。
