# F429 按键、时钟与 SysTick 实验

先预测两个结果。PH2 开启上拉，按键闭合接地，EXTI2 只看上升沿，灯会在按下还是松开时翻转？主频从 30 MHz 切到 45 MHz 后，保持 1 ms 节拍需要改哪个值？

## 复现

在仓库的 `src/` 目录用 Bash、Node.js 24、Arm GNU 工具链运行。若尚未准备过本地内核，先运行 `python3 kernel/stm32f1/hal/sources.py --core-only` 下载并核对锁定的上游源包，再用带 `wasm32-unknown-unknown` 目标的 Rust 运行 `python3 kernel/stm32f4/cpu/build.py`。已有内核时可以离线操作。

```bash
bash examples/f429/io/build.sh
runs=$(mktemp -d)
lesson=(--resources lab/stm32-f4 --circuit examples/f429/circuit.json --case examples/f429/io/key-clock.case.json)
node cli/cosim.mjs verify "${lesson[@]}" --assets lab/stm32-f4/key-ph2.assets.json --out "$runs/ph2" >/dev/null
node cli/cosim.mjs verify "${lesson[@]}" --assets lab/stm32-f4/key-pb2.assets.json --out "$runs/pb2" >/dev/null
node -e 'for (const file of process.argv.slice(1)) { const r = require(file); console.log(r.status, r.firstDifference, r.error) }' "$runs"/{ph2,pb2}/report.json
```

第二次验收预期返回 1。两次用同一[电路](../circuit.json)和[判据](key-clock.case.json)，[构建脚本](build.sh)从同一[固件](irq.c)生成两个版本，只改变 EXTI2 的端口选择。编译产物与资源摘要写入本地 `lab/stm32-f4`，报告写到临时目录。重新使用 PH2 版本即可复测。

## 如何解释报告

1. 看 `evidence.samples`。模型中 SW2 接 PH2，端子编号 114。60、100、180 µs 三个样本依次为高、低、高。第三个样本才应出现一次中断 8。正常版的 PB0 随之变低，3.3 V 经 510 Ω、D0 流入 PB0，电流约 2.364 mA。再次按下后灯仍亮，松开后熄灭。
2. 错版的 `firstDifference` 出现在 180 µs，IRQ8 预期新增 1 次，实测 0 次。此时 PH2 仍有上升沿。对照 `controllers.U1.registers` 中的 `SYSCFG.EXTICR1`，正常版为 1792（0x700），错版为 256（0x100），说明 EXTI2 选到了 PB2。
3. 看中断 -1 和 `SysTick.LOAD`。外部时钟设为 25 MHz，PLLM 为 25，HCLK = 25 × N ÷ 25 ÷ P。每一档用 HCLK 作 SysTick 时钟，每个周期包含 LOAD + 1 个计数。固件每两个节拍停表，切回 HSI 重新配置 PLL，再按新频率重装。切换间隙不计入该节拍。末步核对 SRAM 中累计 6 个节拍和 2 次按键中断，地址分别为 0x20000104、0x20000108。

| N / P | HCLK | PCLK1 | PCLK2 | LOAD |
| --- | --- | --- | --- | ---: |
| 240 / 8 | 30 MHz | 7.5 MHz | 15 MHz | 29999 |
| 240 / 6 | 40 MHz | 10 MHz | 20 MHz | 39999 |
| 360 / 8 | 45 MHz | 11.25 MHz | 22.5 MHz | 44999 |

## 模型边界

`node --test --test-isolation=none tests/f429/io*.test.mjs` 可复测[组件](../../../tests/f429/io.test.mjs)与[固件和 CLI](../../../tests/f429/io-firmware.test.mjs)。组件层另测不停表切换时已累计的计数、外部时钟缺失和 NVIC 抢占分组。寄存器、复位状态与时钟规则参考 [ST RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf#page=210)，SysTick 参考 [ST PM0214](https://www.st.com/resource/en/programming_manual/dm00046982-stm32-cortexm4-mcus-and-mpus-programming-manual-stmicroelectronics.pdf#page=247)。

这是功能级模型。振荡器就绪和 PLL 锁定使用固定仿真延时，不模拟晶振模拟电路、供电裕量、按键抖动、GPIO 边沿斜率或实际指令耗时。上述结果限于自编固件和合成电路。学校 MDK 原工程、板卡丝印与实物波形仍需独立核验。
