# Prelude 源码与构建

[仓库首页](../README.md) · [三层架构](../docs/architecture.md) · [贡献流程](../CONTRIBUTING.md) · [引擎许可](../licenses/README.md)

本目录是命令执行根目录。旧实验记录中的 EDA-Cosim 工作目录对应这里。需要 Node.js 24.14 或更新的 24.x、Python 3.12 和 Bash。

## 从源码验证

```bash
node cli/cosim.mjs --version
node cli/cosim.mjs capabilities
node --test --test-isolation=none tests/registry/*.test.mjs tests/circuit/*.test.mjs
npm --prefix extension ci --ignore-scripts
npm --prefix extension run typecheck
```

## 固件与模型

F103 按键灯先按[主控说明](kernel/README.md)和 [HAL 构建](kernel/stm32f1/hal/README.md)准备 Arm GNU 工具链、Rust wasm32-unknown-unknown 目标与固定归档，再按[独立求解教程](../docs/manual/headless.md)执行。ESP32-C3 的三个工程见[固件开发指南](../docs/固件开发指南.md)。

## 构建插件

集成包依赖本地资源。按 [REBUILD-INPUTS.sha256](REBUILD-INPUTS.sha256) 的相对路径准备获授权的输入，包括 SimulIDE 原版回退包、修改入口、引擎、ROM 与固件。缺失时先运行摘要检查定位，单独安装 npm 依赖无法生成这些资源。

```bash
sha256sum -c REBUILD-INPUTS.sha256
python3 tools/version.py
bash tools/prelude/build.sh
```

产物在 `extension/build/dist/`。[资源装配](extension/config/runtime.ts)同时校验基础引擎和 [调试资源](kernel/debug-assets.json)。在仓库根目录运行 `python3 tools/release.py` 生成 `out/releases/v1.0.0/Prelude-v1.0.0.eext` 和 `SHA256SUMS`。

若已安装 Arm GNU 工具链，可对刚构建的包复验 STM32 封装、镜像和引脚。

```bash
COSIM_EEXT="$PWD/extension/build/dist/local-simulide-cosim_$(python3 tools/version.py).eext" bash tests/stm32/variants.sh
```

标签与 Release 草稿见[发布流程](../docs/releases.md)。
