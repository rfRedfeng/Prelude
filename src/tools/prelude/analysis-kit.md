# Prelude 分析工具

本工具包提供 Node.js 24.14+ 的 CLI 和 stdio MCP。图页连接还需 Python 3.10+ 以及安装匹配扩展的嘉立创 EDA 专业版。安装包和固件由维护者另行提供。可用以下命令核对版本及插件支持的图页命令，均不启动 EDA。

```bash
node src/cli/cosim.mjs --version
node src/cli/cosim.mjs capabilities
python3 -B src/tools/eda-cosim-mcp/server.py --list
```

无需安装固件即可离线复测 NE555、降压、升压、运放和线性稳压器开关电路。将下面两处 `ne555` 一起替换为 `buck`、`boost`、`opamp` 或 `ldo-switch`，期望 `status` 为 `pass` 且 `stopped` 为 `true`。

```bash
node src/cli/cosim.mjs verify --circuit src/core/circuit/examples/ne555.json \
  --assets src/examples/headless/analog.assets.json --case src/examples/verification/ne555.case.json
```

在 MCP 客户端配置 `node` 和 `src/tools/cosim-mcp/server.mjs` 的绝对路径，添加 `--eda` 启用图页工具。仅核验离线电路时可省略 `--eda`，使用 `--resources` 指向自行准备的资源目录。

配套的 `Prelude-manual.zip` 解压后，可以在其父目录执行 `python3 -m http.server 8080 --bind 127.0.0.1 --directory dist`，打开[分析工具教程](http://127.0.0.1:8080/analysis-tools.html)。另可直接打开配套的 `evidence/analysis/report.html` 查看两次 F429 闭环离线实验。完整开发与复建材料在 [Prelude 源码仓库](https://github.com/rfRedfeng/Prelude)。
