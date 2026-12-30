# V01 · 方波驱动 F429 外部中断

信号发生器 FG1 的 OUT 接 STM32F429IGT6 的 PH2，同时接 1 kΩ 对地下拉电阻。FG1 的 GND 直连电路地。真实固件通过 EXTI2 处理上升沿，并在主 SRAM 保留计数。

## 命令行和 MCP

从 `src/` 开始。准备 ARM 交叉编译工具链、Node.js 24 和已有 F429 的 `lab/stm32-f4/stm32f429.wasm`。如编译器不在 PATH，设置 `CROSS_COMPILE` 为实际的工具前缀。

```bash
bash examples/f429/generator/build.sh
node cli/cosim.mjs verify \
  --circuit examples/f429/generator/circuit.json \
  --assets lab/stm32-f4/generator-exti.assets.json \
  --case examples/f429/generator/check.case.json \
  --resources lab/stm32-f4
node --test --test-isolation=none tests/generator/v01.test.mjs
```

预期报告为 `pass`，在直流高电平阶段 PH2 约为 3.143 V。将 FG1 的 OUT 改为 `null` 后复测，首个偏差为 200 µs 的 EXTI2 计数。MCP 以同样三份 JSON 作为 `cosim_verify` 的参数，资源目录指向构建产物。
