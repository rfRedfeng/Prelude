# Prelude 参赛候选源码

此目录对应 Prelude 0.0.1 冻结候选的应用源码。相对路径以 `src/` 为运行根目录。图页入口在 `extension/src/`，求解组件在 `core/`、`kernel/` 和 `sensor-sdk/`。独立入口在 `cli/` 及 `tools/cosim-mcp/`。

## 不加载固件的检查

从本目录用 Node.js 24 运行。

```bash
node cli/cosim.mjs capabilities
node --test --test-isolation=none tests/registry/*.test.mjs tests/circuit/*.test.mjs
```

## 重建参赛 EEXT

从已获授权的固定资源目录将文件放入本目录 `lab/`。按 [资源清单](REBUILD-INPUTS.sha256) 检查摘要，保持路径结构。不建议用后续 Flash 持久化或调试版的同名引擎替换。核心资源来源与约束见 [许可说明](../licenses/README.md)，选入扩展的资源见 [runtime.ts](extension/config/runtime.ts)。

```bash
sha256sum --check REBUILD-INPUTS.sha256
(cd extension && npm ci --ignore-scripts --no-audit --no-fund)
python3 tools/version.py
bash tools/prelude/build.sh
```

参考环境为 Linux/WSL、Node.js 24.14.0、npm、Python 3.12 和 Bash。输出文件为 `extension/build/dist/local-simulide-cosim_v0.0.1.eext`。复建目标 SHA-256 为 `48873f292294803478385ae0f49d71760672b249dfe649852f46ca1e953aeb9f`。完整的本地源码交付快照曾带经校验的固定输入进行复建，此目录的公开预备稿省略这些固定二进制。

构建 F103 离线示例时，核对 `kernel/stm32f1/check.sh` 与 `kernel/stm32f1/hal/sources.py` 中的固定来源。需 ARM 交叉工具链及支持 `wasm32-unknown-unknown` 的 Rust。首次准备资源时按脚本使用的固定归档和校验值取得依赖。三组 ESP32-C3 示例的构建说明见[配置工具链和编译](../docs/固件开发指南.md)。
