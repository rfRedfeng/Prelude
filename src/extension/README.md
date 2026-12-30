# Prelude 嘉立创扩展

[安装](../../docs/安装指南.md) · [图页转换](../../docs/manual/conversion.md) · [测量](../../docs/manual/measure.md) · [构建](../README.md) · [组件开发](../../docs/manual/developer.md)

- [入口和菜单](src/index.ts)接入专业版事件。[图页控制器](src/controller.ts)处理会话、固件与仪器。
- [商城匹配](src/catalogue.ts)与[绑定校验](src/bindings.ts)决定原图实例如何接入模型。
- [处理器装配](src/processor-packages.ts)和[器件适配](src/registry.ts)消费共享组件。窗口在 `iframe/`，不负责推进时钟。
- [构建资源](config/runtime.ts)按摘要核对输入。[打包](build/packaged.ts)校验随附的引擎与许可。安装前备份同 ID 的原版。

本目录的 npm 包版本属于 SDK。Prelude 产品版本见 [extension.json](extension.json)，由[版本工具](../tools/version.py)同步 CLI 和Prelude MCP。
