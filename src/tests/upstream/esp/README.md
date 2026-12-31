# ESP-IDF 开关、LED 与计时验证

准备好下述本地资源，在仓库的 `src/` 目录打开终端。只运行已有工程需要 Node.js 24，实测 24.14.0。命令启动本地 MCP 标准输入输出子进程，无需安装 npm 依赖或远程服务。

```sh
node --test --test-isolation=none --test-name-pattern="^c6 ·" tests/upstream/esp/gpio.test.mjs
```

这条命令验证 ESP32-C6。将 `c6` 替换成下表参数即可切换目标。去掉 `--test-name-pattern` 及其参数可一次运行八个配置。每次验证都创建新会话，实际执行相应的合并固件。

| 参数 | 芯片或版本 | 编译 GPIO 示例使用的 ESP-IDF | 引擎计时步 / µs |
| --- | --- | --- | ---: |
| classic | ESP32 | v5.5.6 | 240 |
| c3 | ESP32-C3 | v5.5.6 | 160 |
| s3 | ESP32-S3 | v5.5.6 | 240 |
| c5 | ESP32-C5 | v5.5.6 | 240 |
| c6 | ESP32-C6 | v5.5.6 | 160 |
| p4 | ESP32-P4 v1.0 | v5.5.6 | 360 |
| p4rev3 | ESP32-P4 v3.1 | v5.5.6 | 360 |
| s31 | ESP32-S31 | v6.1 | 320 |

## 读懂结果

[固件源码](firmware/main/main.c) 调用 ESP-IDF GPIO 驱动。SW1 闭合时，3.3 V 接到 IO4，断开时 R2（10 kΩ）将其拉低。IO5 通过 R1（330 Ω）驱动绿色 LED D1。输入改变时，IO2 还会快速拉高并拉低，串口打印芯片名、输入和 `esp_timer_get_time()`。

| 采样时刻 | 此前的操作 | IO4 | IO5 驱动电压 | D1 电流 |
| ---: | --- | ---: | ---: | ---: |
| 55 ms | 初始断开 | 0 | 0 V | 0 mA |
| 65 ms | 55 ms 时闭合 | 1 | 3.3 V | 约 3.514 mA |
| 75 ms | 65 ms 时断开 | 0 | 0 V | 0 mA |

- MCP 测试先读 SRAM 并单步，再按表操作并读取端口、电流、UART 和调试状态。两次开关动作相隔 10 ms，后两次串口时间的差值应约为 10000 µs，允许相差一个 1 ms 调度周期。不同芯片的启动耗时和计时器原点可能不同。
- 独立内核测试记录 IO2 的上升沿、下降沿，并显示两个边沿之间的计时步数。它检验固件连续两次 GPIO 写入都能被引擎上报。
- C6 额外交换 IO5 与 IO2 的接线。此时闭合开关仍能在串口读到高电平，LED 只收到短脉冲，最终电流回到零。

本地电路、资源清单和固件位于 `lab/debug-engines/`，同一示例分别以 `c6-gpio.json`、`c6-gpio.assets.json`、`c6-gpio.bin` 命名。可把前两个 JSON 的内容分别用于 `cosim_debug_start` 的 `circuit` 与 `assets`，MCP 服务的资源目录指向同一文件夹。调试工具的常规演示 `node tools/debug/demo.mjs c6` 运行 Hello world。

## 修改并重编

使用激活了相应 ESP-IDF、目标工具链及 Python 环境的 Bash 终端。生成步骤使用 SDK 自带的 CMake、Ninja 和 esptool，默认并行六个任务，可以将环境变量 `JOBS` 设为 2 减少内存占用。先修改 [main.c](firmware/main/main.c)，再执行以下命令。

```sh
bash tests/upstream/esp/build.sh c6
node tests/upstream/esp/fixtures.mjs c6
node --test --test-isolation=none --test-name-pattern="^c6 ·" tests/upstream/esp/gpio.test.mjs
```

脚本使用每个目标单独的构建目录，通过 `flash_args` 合并引导程序、默认分区表和应用。第二步更新固件摘要、清单和电路。新生成的 `lab/upstream/esp/fixtures/c6.json`、`c6.assets.json` 和 `c6-gpio.bin` 只优先于同一目标的随包副本。若修改了逻辑或串口格式，请同步更新 [预期结果](gpio.test.mjs)。更换 SDK 或修改 `sdkconfig.defaults` 时，先将相应的 `lab/upstream/esp/c6` 构建目录移到别处，避免旧配置继续生效。

全量重建分两次。前两行使用 v5.5.6，后两行使用 v6.1。

```sh
bash tests/upstream/esp/build.sh classic c3 s3 c5 c6 p4 p4rev3
node tests/upstream/esp/fixtures.mjs classic c3 s3 c5 c6 p4 p4rev3
```

```sh
bash tests/upstream/esp/build.sh s31
node tests/upstream/esp/fixtures.mjs s31
```

## 版本与边界

- ESP32-P4 的两个配置使用相同的芯片 ID。旧配置使用上游 RevLt3 与 rev0 ROM，新配置使用 RevGe3 与 rev300 ROM。固件的硅版本范围必须同时匹配引导程序和所有应用分区。编译 `p4` 时采用 v1.0 配置，`p4rev3` 采用 v5.5.6 的 v3.1 默认配置。重建调试引擎前，可用 `bash tests/upstream/esp/build.sh p4rev3-hello` 生成 SDK 自带的 Hello world。其他新增配置的启动样例来自固定版本的 esp32sim 归档。
- 这组验证覆盖软件 GPIO、固件计时、UART 控制台、单步和调试读回。新增虚拟转接板按型号开放 GPIO。调试寄存器 `PAD.IOx` 低四位依次表示输出值、输出使能、上拉和下拉。S31 读取上游实际引脚驱动状态。现有 C3、S3 继续使用各自的接口。
- 计时按上游引擎的功能模型换算。S3 与 P4 rev3 的示例固件分别配置 160 和 400 MHz，当前引擎分别按 240 和 360 步/µs 推进。短脉冲宽度只用于检查仿真事件。上述结果不代表物理时序精度、全部复用引脚、DMA、射频、所有外设、实板或嘉立创 EDA 原生客户端验收。

## 同一套 I²C 和 SPI 电路验证八个配置

先准备上文的调试资源包。以下命令在 `src/` 执行，前两行分别用 ESP-IDF v5.5.6 和 v6.1 的环境。编译产物位于 `lab/upstream/esp/buses/`，不会覆盖开关灯固件。

```sh
BUS_PROBE=1 bash tests/upstream/esp/build.sh classic c3 s3 c5 c6 p4 p4rev3
BUS_PROBE=1 bash tests/upstream/esp/build.sh s31
node --test --test-isolation=none tests/upstream/esp/{gpio,pads,buses}.test.mjs
```

[固件](bus.c)用 GPIO 方向切换模拟开漏。[电路测试](buses.test.mjs)通过本地 MCP 创建会话，将 IO0、IO1 分别接 BH1750 的 SCL、SDA，各用 4.7 kΩ 上拉至 3V3，ADDR 接地。IO2、IO3、IO4、IO5 顺序接 W25Q32JV 的 SCK、MOSI、MISO、CS，WP 与 HOLD 接 3V3。两颗器件共地，供电 3.3 V。

预期日志为 `BUS light=1 absent=0 flash=ef4016 raw=360`。0x23 应答、0x24 不应答，默认 300 lx 转换为 360，Flash 经 SPI 模式 0 返回 JEDEC ID。[输入回读](pads.test.mjs)另测六个调试配置的 GPIO 两组寄存器。S31 必须由固件先使能输入。

仅用于虚拟电路。该固件会复用启动、串口或存储引脚，切勿烧录到开发板。结果覆盖软件总线，不验证硬件 I²C、SPI 控制器或 DMA。

## ESP-IDF 硬件驱动验收

使用本次构建的八套 Wasm 和匹配的 ROM，放在 `src/lab/debug-engines/`。固定摘要见 [C3 与 S3](../../../kernel/debug-assets.json)和[其他型号](../../../kernel/families/assets.json)。在 `src/` 下分别激活上表的 v5.5.6 和 v6.1 执行对应编译行，生成物位于 `lab/upstream/esp/hardware/`。

```sh
BUS_PROBE=hardware bash tests/upstream/esp/build.sh classic c3 s3 c5 c6 p4 p4rev3
BUS_PROBE=hardware bash tests/upstream/esp/build.sh s31
node --test --test-isolation=none tests/upstream/esp/hardware.test.mjs
```

[驱动源码](hardware.c)使用 ESP-IDF 的 SPI 主机、UART 和 I²C 主机驱动。SPI2 以 SPI_DMA_CH_AUTO 申请收发通道，轮询等候完成。发出 0x9F 的控制器从 DMA 缓冲区取数，仿真器按引脚路由驱动时钟和数据，采样电路上的 MISO，再交给芯片的 DMA 描述符处理逻辑。UART1 的 TX 和 RX 用电路网络连接。I²C0 探测地址后写转换命令并读取两字节。

[验收脚本](hardware.test.mjs)通过本地 MCP 对每个配置运行两次同一固件。[接线与预期结果](../../../../docs/manual/chips.md#esp-的-gpio-和外设)列出信号及限制。反向用例把主控的 MISO 改接地、RX 改接高，同时改变照度，要求 Flash ID 为零、串口无接收、光照读数随输入变化。此测试不启动 EDA 客户端。
