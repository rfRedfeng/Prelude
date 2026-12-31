# 支持的芯片与模型登记

在原理图上选型时，先看**完整订货型号和封装**。要排查一段固件时，再按所需外设选择**执行模型**。同一颗芯片可以有多种模型，下表各项有重叠，不能相加当作芯片总数。

| 我想做什么 | 选择 | 能验证到哪一步 |
| --- | --- | --- |
| 直接用原理图里的器件 | ESP32-C3-WROOM-02-N4，或 [30 款 STM32 实体封装](stm32.md#实体封装表) | 逐脚核对供电、信号与封装。STM32 包括 F103、F407、F429 |
| 用 ESP-IDF 驱动温控灯 | C3 模组或 S3 虚拟转接 | 执行合并镜像，检查 GPIO、I²C、串口和日志。S3 可切换观察核 |
| 试其他 ESP 目标 | ESP32、C5、C6、P4、S31 调试转接 | ROM 启动、UART0、GPIO、I²C0、UART1、SPI2 收发 DMA。P4 v1.0 与 v3.1 分开选 |
| 用 STM32 验证不同容量和脚序 | F103C8、F429IG 示例模块及下列 F1/F4 通用 GPIO 模型 | 通用模型覆盖整数指令、主 SRAM、A/B/C 部分 GPIO。需 PLL、DMA、中断等时逐项对照模型 |
| 运行 CubeMX 初始化和 HAL | 以 `.soc` 结尾的 STM32 整机配置 | 54 项配置覆盖 GPIO、SysTick 探针。另有 F103C8 和 F411VE 工程验证，其他外设按具体用例核对 |

## ESP 的 GPIO 和外设

| 芯片 | 可接线的 GPIO 编号 |
| --- | --- |
| ESP32 | 0–23、25–27、32–39，其中 34–39 仅输入 |
| ESP32-C3 模组 | 0–10、18、19 |
| ESP32-S3 | 0–21、26–48 |
| ESP32-C5 | 0–28 |
| ESP32-C6 | 0–30 |
| ESP32-P4 两个版本 | 0–54 |
| ESP32-S31 | 0–28、30–40、42–61 |

按信号名接线。虚拟转接的脚号是模型内部编号，实际封装、启动绑带及 Flash 占用需单独核对。旧转接图中的 IO2、IO4、IO5 保留原脚号。新增端子整组缺失时按悬空处理。

七款均支持通过 ESP-IDF 驱动配置 GPIO 矩阵。下表是联测固件使用的接线。更换管脚时同步修改固件和图上的网络。此布局仅供虚拟电路验证，实板需避开启动、调试和存储引脚。

| 控制器 | 固件配置与接线 | 验证方法 |
| --- | --- | --- |
| I²C0 主机 | IO0 接 SCL，IO1 接 SDA，各用 4.7 kΩ 上拉到 3V3。BH1750 的 ADDR 接地 | 100 kHz，地址 0x23。照度从 300 调到 500 lx，原始读数从 360 变为 600 |
| SPI2 主机 | IO2、3、4、5 顺序接 W25Q32JV 的 SCK、MOSI、MISO、CS。WP 和 HOLD 接 3V3 | 模式 0、1 MHz、全双工，发送 0x9F 和三个零，检查 DMA 接收缓冲区后三字节 EF 40 16 |
| UART1 | TX 与 RX 外部接线回环。经典 ESP32 用 IO18、19，其他配置用 IO6、7 | 115200、8N1，发送 Z 收到 0x5A。断开回接并将 RX 接高后不应收到字节 |

保留 GPIO 位操作总线。UART0 用作日志控制台。硬件路径按功能计时，SPI2 限单线全双工数据段。DMA 验证限 SPI2 收发，未覆盖 UART DMA、独立命令与地址阶段、全部控制器实例、全部复用组合或精确的实物时序。

## 完整封装与示例模块

在「库 → 器件 → Prelude」搜索型号时，还可以添加 `完整封装` 或 `示例模块`，按图纸用途筛选。以两种 F429 为例，这两个条目都使用 `stm32f429ig` 目标和 `stm32f4.course` 引擎。

| 目的 | 库中选择 | 端子与器件 ID |
| --- | --- | --- |
| 核对原理图上的实际脚号 | 主控 · 完整封装 → STM32F429IGT6，料号 C54328 | LQFP176 的 176 个物理脚，`st.stm32f429igt6.lqfp176.v1` |
| 运行 [04 三总线与 OLED](buses.md) | 主控 · 示例模块 → STM32F429IG | 12 个端子，`st.stm32f429ig.virtual.v1` |

示例模块引出 VDD、NRST、GND、PA9、PB6 至 PB9、PB12 至 PB15。迁移到完整封装时按信号名重新映射，并按物理脚表逐项检查供电和复位。完整封装表示引脚布局完整，外设仿真能力仍取决于执行引擎。

## 为什么采用登记制

原理图符号记录外形、脚号和网络。Prelude 还需要知道每个脚的电气作用、器件如何响应，以及哪一个引擎能执行固件。**登记制**把这些信息分开维护。

1. **识别器件。** 根据商城料号、制造商型号和封装查表。比如 C8734 对应 STM32F103C8T6。遇到一颗未匹配的 U 器件时，先核实模型是否兼容。
2. **绑定实例。** 把模型端子映射到原图真实脚号，再核对每个网络、供电和极性。相同型号可以有多个位号，各自保存状态。自绘模块可手动指定兼容模型并[校验映射](conversion.md)。
3. **装配引擎。** 处理器目标决定可用引脚、内存布局、固件检查和执行后端。以 F103C8 为例，专用模型的硬件 I²C1 温控例程与整机模型的软件 I²C 温控例程走不同路径。切换时同时核对程序、时钟和接线。
4. **补齐模型。** 只有图形的器件按开路处理。没有兼容模型时，提交[新增主控、器件或求解器](https://github.com/rfRedfeng/Prelude/issues/new?template=component.yml)，附完整型号、规格书、脚表、最小电路与预期现象。实现步骤见[组件怎么接入](developer.md#组件怎么接入)。

## 按目标 ID 查找

下面的清单来自 `node src/cli/cosim.mjs capabilities`。可直接搜索 `stm32f411ce` 等目标 ID。`devices` 对应基础登记，`experimental` 对应按需装配的调试或整机目标。下表按器件库名称显示示例模块。CLI 返回的旧型号描述可能含「虚拟转接」，请按器件 ID 区分。实际运行仍需匹配的固件和引擎资源。

<!-- targets:start -->

### 基础主控、示例模块与转接

| 目标 ID | 型号 | 商城料号或类别 | 引擎 |
| --- | --- | --- | --- |
| `esp32c3` | ESP32-C3-WROOM-02-N4 | C2934560 | `esp32sim` |
| `esp32s3` | ESP32-S3 · 虚拟转接 | 虚拟转接 | `esp32sim.s3` |
| `stm32f103c8` | STM32F103C8 | 示例模块 | `stm32f1.hsi8` |
| `stm32f103c8` | STM32F103C8T6 | C8734 | `stm32f1.hsi8` |
| `stm32f103cb` | STM32F103CBT6 | C8304 | `stm32f1.hsi8.density` |
| `stm32f103r8` | STM32F103R8T6 | C46034 | `stm32f1.hsi8.density` |
| `stm32f103rb` | STM32F103RBT6 | C8735 | `stm32f1.hsi8.density` |
| `stm32f103rc` | STM32F103RCT6 | C8323 | `stm32f1.hsi8.density` |
| `stm32f103rd` | STM32F103RDT6 | C88435 | `stm32f1.hsi8.density` |
| `stm32f103re` | STM32F103RET6 | C8322 | `stm32f1.hsi8.density` |
| `stm32f103v8` | STM32F103V8T6 | C2685653 | `stm32f1.hsi8.density` |
| `stm32f103vb` | STM32F103VBT6 | C8314 | `stm32f1.hsi8.density` |
| `stm32f103vc` | STM32F103VCT6 | C8313 | `stm32f1.hsi8.density` |
| `stm32f103vd` | STM32F103VDT6 | C41527 | `stm32f1.hsi8.density` |
| `stm32f103ve` | STM32F103VET6 | C8308 | `stm32f1.hsi8.density` |
| `stm32f103zc` | STM32F103ZCT6 | C88442 | `stm32f1.hsi8.density` |
| `stm32f103zd` | STM32F103ZDT6 | C8302 | `stm32f1.hsi8.density` |
| `stm32f103ze` | STM32F103ZET6 | C8287 | `stm32f1.hsi8.density` |
| `stm32f407ie` | STM32F407IET6 | C96313 | `stm32f4.course.density` |
| `stm32f407ig` | STM32F407IGT6 | C33993 | `stm32f4.course.density` |
| `stm32f407ve` | STM32F407VET6 | C28730 | `stm32f4.course.density` |
| `stm32f407vg` | STM32F407VGT6 | C12345 | `stm32f4.course.density` |
| `stm32f407ze` | STM32F407ZET6 | C36869 | `stm32f4.course.density` |
| `stm32f407zg` | STM32F407ZGT6 | C19156 | `stm32f4.course.density` |
| `stm32f429ie` | STM32F429IET6 | C95449 | `stm32f4.course.density` |
| `stm32f429ig` | STM32F429IG | 示例模块 | `stm32f4.course` |
| `stm32f429ig` | STM32F429IGT6 | C54328 | `stm32f4.course` |
| `stm32f429ii` | STM32F429IIT6 | C75389 | `stm32f4.course.density` |
| `stm32f429ve` | STM32F429VET6 | C95447 | `stm32f4.course.density` |
| `stm32f429vg` | STM32F429VGT6 | C95448 | `stm32f4.course.density` |
| `stm32f429vi` | STM32F429VIT6 | C92002 | `stm32f4.course.density` |
| `stm32f429ze` | STM32F429ZET6 | C84456 | `stm32f4.course.density` |
| `stm32f429zg` | STM32F429ZGT6 | C46525 | `stm32f4.course.density` |
| `stm32f429zi` | STM32F429ZIT6 | C84808 | `stm32f4.course.density` |

### STM32 整机（54 项）

| 系列 | 数量 | 目标 ID |
| --- | ---: | --- |
| C0 | 1 | `stm32c031.soc` |
| F0 | 3 | `stm32f030.soc`、`stm32f042.soc`、`stm32f072.soc` |
| F1 | 2 | `stm32f103c8.soc`、`stm32f103cb.soc` |
| F2 | 1 | `stm32f207.soc` |
| F3 | 1 | `stm32f303.soc` |
| F4 | 16 | `stm32f401.soc`、`stm32f405rg.soc`、`stm32f405vg.soc`、`stm32f407.soc`、`stm32f407ve.soc`、`stm32f410rb.soc`、`stm32f411.soc`、`stm32f412ce.soc`、`stm32f413zh.soc`、`stm32f415og.soc`、`stm32f417ig.soc`、`stm32f427zg.soc`、`stm32f429.soc`、`stm32f439zi.soc`、`stm32f446re.soc`、`stm32f469i.soc` |
| F7 | 5 | `stm32f746.soc`、`stm32f756zg.soc`、`stm32f765ii.soc`、`stm32f767zi.soc`、`stm32f769i.soc` |
| G0 | 3 | `stm32g030c8.soc`、`stm32g070rb.soc`、`stm32g071.soc` |
| G4 | 3 | `stm32g431kb.soc`、`stm32g474re.soc`、`stm32g491re.soc` |
| H5 | 2 | `stm32h563zi.soc`、`stm32h573.soc` |
| H7 | 4 | `stm32h742ii.soc`、`stm32h743zi.soc`、`stm32h745zi.soc`、`stm32h750vb.soc` |
| L0 | 1 | `stm32l052.soc` |
| L4 | 3 | `stm32l432kc.soc`、`stm32l476.soc`、`stm32l496.soc` |
| L5 | 2 | `stm32l552ze.soc`、`stm32l562.soc` |
| N6 | 1 | `stm32n657x0.soc` |
| U0 | 1 | `stm32u031.soc` |
| U5 | 2 | `stm32u575zi.soc`、`stm32u585ai.soc` |
| WB | 3 | `stm32wb05kz.soc`、`stm32wb09ke.soc`、`stm32wb55.soc` |

### STM32 通用 GPIO 转接（242 项）

| 系列 | 数量 | 目标 ID |
| --- | ---: | --- |
| F100 | 19 | `stm32f100c4`、`stm32f100c6`、`stm32f100c8`、`stm32f100cb`、`stm32f100r4`、`stm32f100r6`、`stm32f100r8`、`stm32f100rb`、`stm32f100rc`、`stm32f100rd`、`stm32f100re`、`stm32f100v8`、`stm32f100vb`、`stm32f100vc`、`stm32f100vd`、`stm32f100ve`、`stm32f100zc`、`stm32f100zd`、`stm32f100ze` |
| F101 | 29 | `stm32f101c4`、`stm32f101c6`、`stm32f101c8`、`stm32f101cb`、`stm32f101r4`、`stm32f101r6`、`stm32f101r8`、`stm32f101rb`、`stm32f101rc`、`stm32f101rd`、`stm32f101re`、`stm32f101rf`、`stm32f101rg`、`stm32f101t4`、`stm32f101t6`、`stm32f101t8`、`stm32f101tb`、`stm32f101v8`、`stm32f101vb`、`stm32f101vc`、`stm32f101vd`、`stm32f101ve`、`stm32f101vf`、`stm32f101vg`、`stm32f101zc`、`stm32f101zd`、`stm32f101ze`、`stm32f101zf`、`stm32f101zg` |
| F102 | 8 | `stm32f102c4`、`stm32f102c6`、`stm32f102c8`、`stm32f102cb`、`stm32f102r4`、`stm32f102r6`、`stm32f102r8`、`stm32f102rb` |
| F103 | 28 | `stm32f103c4`、`stm32f103c6`、`stm32f103cb`、`stm32f103r4`、`stm32f103r6`、`stm32f103r8`、`stm32f103rb`、`stm32f103rc`、`stm32f103rd`、`stm32f103re`、`stm32f103rf`、`stm32f103rg`、`stm32f103t4`、`stm32f103t6`、`stm32f103t8`、`stm32f103tb`、`stm32f103v8`、`stm32f103vb`、`stm32f103vc`、`stm32f103vd`、`stm32f103ve`、`stm32f103vf`、`stm32f103vg`、`stm32f103zc`、`stm32f103zd`、`stm32f103ze`、`stm32f103zf`、`stm32f103zg` |
| F105 | 6 | `stm32f105r8`、`stm32f105rb`、`stm32f105rc`、`stm32f105v8`、`stm32f105vb`、`stm32f105vc` |
| F107 | 4 | `stm32f107rb`、`stm32f107rc`、`stm32f107vb`、`stm32f107vc` |
| F401 | 12 | `stm32f401cb`、`stm32f401cc`、`stm32f401cd`、`stm32f401ce`、`stm32f401rb`、`stm32f401rc`、`stm32f401rd`、`stm32f401re`、`stm32f401vb`、`stm32f401vc`、`stm32f401vd`、`stm32f401ve` |
| F405 | 5 | `stm32f405oe`、`stm32f405og`、`stm32f405rg`、`stm32f405vg`、`stm32f405zg` |
| F407 | 6 | `stm32f407ie`、`stm32f407ig`、`stm32f407ve`、`stm32f407vg`、`stm32f407ze`、`stm32f407zg` |
| F410 | 6 | `stm32f410c8`、`stm32f410cb`、`stm32f410r8`、`stm32f410rb`、`stm32f410t8`、`stm32f410tb` |
| F411 | 6 | `stm32f411cc`、`stm32f411ce`、`stm32f411rc`、`stm32f411re`、`stm32f411vc`、`stm32f411ve` |
| F412 | 8 | `stm32f412ce`、`stm32f412cg`、`stm32f412re`、`stm32f412rg`、`stm32f412ve`、`stm32f412vg`、`stm32f412ze`、`stm32f412zg` |
| F413 | 10 | `stm32f413cg`、`stm32f413ch`、`stm32f413mg`、`stm32f413mh`、`stm32f413rg`、`stm32f413rh`、`stm32f413vg`、`stm32f413vh`、`stm32f413zg`、`stm32f413zh` |
| F415 | 4 | `stm32f415og`、`stm32f415rg`、`stm32f415vg`、`stm32f415zg` |
| F417 | 6 | `stm32f417ie`、`stm32f417ig`、`stm32f417ve`、`stm32f417vg`、`stm32f417ze`、`stm32f417zg` |
| F423 | 5 | `stm32f423ch`、`stm32f423mh`、`stm32f423rh`、`stm32f423vh`、`stm32f423zh` |
| F427 | 8 | `stm32f427ag`、`stm32f427ai`、`stm32f427ig`、`stm32f427ii`、`stm32f427vg`、`stm32f427vi`、`stm32f427zg`、`stm32f427zi` |
| F429 | 16 | `stm32f429ag`、`stm32f429ai`、`stm32f429be`、`stm32f429bg`、`stm32f429bi`、`stm32f429ie`、`stm32f429ii`、`stm32f429ne`、`stm32f429ng`、`stm32f429ni`、`stm32f429ve`、`stm32f429vg`、`stm32f429vi`、`stm32f429ze`、`stm32f429zg`、`stm32f429zi` |
| F437 | 7 | `stm32f437ai`、`stm32f437ig`、`stm32f437ii`、`stm32f437vg`、`stm32f437vi`、`stm32f437zg`、`stm32f437zi` |
| F439 | 11 | `stm32f439ai`、`stm32f439bg`、`stm32f439bi`、`stm32f439ig`、`stm32f439ii`、`stm32f439ng`、`stm32f439ni`、`stm32f439vg`、`stm32f439vi`、`stm32f439zg`、`stm32f439zi` |
| F446 | 8 | `stm32f446mc`、`stm32f446me`、`stm32f446rc`、`stm32f446re`、`stm32f446vc`、`stm32f446ve`、`stm32f446zc`、`stm32f446ze` |
| F469 | 18 | `stm32f469ae`、`stm32f469ag`、`stm32f469ai`、`stm32f469be`、`stm32f469bg`、`stm32f469bi`、`stm32f469ie`、`stm32f469ig`、`stm32f469ii`、`stm32f469ne`、`stm32f469ng`、`stm32f469ni`、`stm32f469ve`、`stm32f469vg`、`stm32f469vi`、`stm32f469ze`、`stm32f469zg`、`stm32f469zi` |
| F479 | 12 | `stm32f479ag`、`stm32f479ai`、`stm32f479bg`、`stm32f479bi`、`stm32f479ig`、`stm32f479ii`、`stm32f479ng`、`stm32f479ni`、`stm32f479vg`、`stm32f479vi`、`stm32f479zg`、`stm32f479zi` |

### ESP 调试转接（6 项）

| 系列 | 数量 | 目标 ID |
| --- | ---: | --- |
| ESP32 | 6 | `esp32`、`esp32c5`、`esp32c6`、`esp32p4`、`esp32p4rev3`、`esp32s31` |

<!-- targets:end -->

## 如何验证选对了模型

先用一盏灯或一条串口消息建立基准。核对程序能越过复位入口，输入改变后 GPIO 电压、支路电流和输出一起改变。再接入目标总线。详见[编译与加载](firmware.md)、[日志与单步调试](debug.md)和 [MCP 验收](headless.md)。
