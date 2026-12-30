# EDA-Cosim 本地仿真

本目录的 [SensorSim](sensorsim/README.md) 是独立的 v0.3 源码副本，包含固件仿真 CLI、场景、判定规则、测试和 [AI Skill](sensorsim/skills/sensorsim/SKILL.md)。从 Prelude 的 `src/` 目录执行以下命令。

```bash
python3 service/sensorsim/tools/setup.py
bash service/sensorsim/bin/sensorsim verify --output service/sensorsim/out
python3 -m unittest discover -s service/sensorsim/tests
```

已有官方压缩包时安装命令可追加 `--offline /path/to/archives`。验证自有固件时追加 `--chip esp32c3 --board "$BOARD" --firmware "$MERGED_BIN"`。模型放在板描述旁。每轮运行目录含 summary.json，各场景单独保留原始报告。运行文件仅供本地使用。

## 与插件的接入边界

当前本地集成版已能在扩展内绑定模型、执行固件并求解电路，使用插件无需部署本目录的工具。这里的原生 CLI 单独读取 board.json，执行 check 与 verify 对照。两条路径分别记录输入和结果，详见[当前架构](../../docs/architecture.md)。

当前安装器提供 SHT31、MH-Z19B、按键和 TMP123 示例。SSD1306、WS2812 和 DHT22 的上游模型接入及画面显示仍待开发。
