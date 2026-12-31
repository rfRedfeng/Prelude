# 参与 Prelude

## 从 Issue 开始

在 [Issues](https://github.com/rfRedfeng/Prelude/issues) 搜索现有讨论。遇到故障时选择[故障复现](https://github.com/rfRedfeng/Prelude/issues/new?template=bug.yml)，想加芯片或器件时选择[组件提案](https://github.com/rfRedfeng/Prelude/issues/new?template=component.yml)，教程和其他建议使用[功能建议](https://github.com/rfRedfeng/Prelude/issues/new?template=feature.yml)。愿意实现时在讨论中写下计划修改的模块和验收方法。小型文档修订可以直接发 PR。可用[兼容性与安装验收](https://github.com/rfRedfeng/Prelude/issues/new?template=compatibility.yml)记录安装、升级与共存结果。请说明使用的图页、启动入口、保存重开结果与恢复方式。

复现材料优先使用公开示例或合成电路。删除私人信息、设备标识与凭据。安全问题请按[安全说明](SECURITY.md)私下报告。

## 开发分支与提交

1. Fork 仓库，从最新的 `main` 建立短分支，例如 `feat/bh1750`、`fix/i2c-ack` 或 `docs/quickstart`。一个 PR 解决一个问题。
2. 阅读[三层架构](docs/development/architecture.md)与[源码构建](src/README.md)。在仓库根目录运行下方的检查。
3. 按独立功能提交，例如 `fix(measurement): 修复末字节应答采样`。提交内容以源码、测试、公开示例和文档为主。插件、私有图页和固件二进制留在本地。
4. 向 `main` 提交 PR，关联 Issue，写明受影响入口、验证命令、首次偏差及未测项。维护者复查后合并。版本号和标签由维护者按[发布流程](docs/validation/releases.md)管理。

```bash
bash tools/check.sh
npm --prefix src/extension ci --ignore-scripts
npm --prefix src/extension run typecheck
npm --prefix docs/manual ci --ignore-scripts
npm --prefix docs/manual run build
```

基础检查需要 Bash、Node.js 24.14+ 的 24.x 和 Python 3.12。修改 STM32 登记后，在根目录执行 `node src/tools/prelude/stm32.mjs --write` 同步实体封装表。变更主控或引擎登记后，运行 `node src/tools/prelude/targets.mjs --write` 更新[芯片清单](docs/manual/chips.md)。新增器件时给出正常接线、断线或错址、两个实例相互隔离的测试。注明验证发生在独立求解、模拟宿主、原生客户端还是实板。

## 器件和引擎示例

从[可执行教程](docs/manual/components.md)开始，按需选择下面的命令。第一条登记一个自定义 I²C 传感器，核对双实例、量程和错址。第二条给已登记的 F103 加可选后端，核对缺资源时的行为。教程另有用实际引擎执行最小固件的命令。

```bash
node docs/manual/examples/sensor.mjs
node docs/manual/examples/engine.mjs
```

涉及新后端时列出目标、计时、镜像限制、外设范围、资源来源与对应源码。固件与仿真引擎均按实际授权使用。修改使用说明请同时检查[教程网站](docs/manual/publishing.md)和插件内的入口名称。桌面端实测环境、模拟宿主与离线用例的结果分别记录。

## 新固件和传感器

按[登记与验收指南](docs/validation/acceptance.md)添加固件源码、构建脚本、电路和判据。运行 `bash tools/accept.sh`。在 PR 中指出报告里对应的 `suites[].name`、固件绑定与预期首次偏差。需要修改判据时附规格书依据和变更前后的读数。

## 维护者

公开仓库启用 Issues。建议为 `main` 配置拉取请求规则，要求 `source`、`Firmware and sensors` 和文档构建检查通过，禁用强推和删除。发布标签 `v*` 仅供维护者创建。GitHub 规则需在远程仓库单独启用。自有源码贡献遵循 [Apache-2.0](LICENSE)，新增依赖附上游版本、许可与修改说明。
