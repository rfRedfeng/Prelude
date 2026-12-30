# 版本与 GitHub Releases

本轮将独立扩展、CLI、Prelude MCP 与四份示例固件统一为 **v1.0.0**。安装包和扩展清单使用三段数字版本，Git 标签使用小写 `v` 前缀。嘉立创开发 SDK、构建工具和上游组件保留自己的版本。仿真和调试共用一个 EEXT。

## 从干净检出复建

按[源码构建](../src/README.md)准备工具链和依赖。从公开上游构建固定输入，或从已校验的同版独立 EEXT 恢复。后者只能复核装配过程。以下命令从仓库根目录执行。

```bash
python3 src/tools/version.py
node src/cli/cosim.mjs --version
python3 examples/prepare.py
python3 src/tools/prelude/prepare.py
bash tools/marketplace.sh
python3 src/tools/prelude/prepare.py --verify-eext out/marketplace/Prelude-v1.0.0.eext
node examples/verify.mjs out/marketplace/Prelude-v1.0.0.eext
```

1. [版本工具](../src/tools/version.py)应输出 `v1.0.0`。核对[配置](../src/extension/extension.json)中 `maplen-prelude`、`2e5226685b954c85b44a0765bcf6c44b`、显示名、入口、许可证和菜单。后续发行只按变更选择一次 `patch`、`minor` 或 `major`，同步 [CHANGELOG](../CHANGELOG.md)、示例、网站与包名。
2. [构建输入清单](../src/REBUILD-INPUTS.sha256)固定引擎、ROM、模型和示例镜像等资源。包内 `dist/resources.json` 供插件核验当前版本与已登记资源。整包和归档另用 `SHA256SUMS`，重新构建后逐项复核。不要为消除错误直接刷新锁定值。
3. 扩展广场候选文件为 `out/marketplace/Prelude-v1.0.0.eext`。开发包、兼容性测试包和历史备份单独保存。只将相同提交产生的扩展、示例、源码归档、许可说明及校验文件放入交付目录。投稿素材、私有工程、缓存、凭据和原始日志不要加入 Git 或 Release。
4. 在交付目录执行 `sha256sum -c SHA256SUMS`。Windows 可用 `Get-FileHash -Algorithm SHA256 .\Prelude-v1.0.0.eext` 比对安装包。按[验收清单](验证状态.md)复测真实宿主，另行核准[第三方来源、分发条件及对应源码](../licenses/README.md)。

## Windows 工具与教程归档

示例归档从同一次构建的独立 EEXT 中取出 `dist/thermal.bin`、`dist/pwm-layout-c3.bin`、`dist/cat-typing-c3.bin` 和 `dist/f429-bus-display.bin`，在归档根目录的 `firmware/` 中保留原名，便于在已有工程中手动加载。其余示例工程与源文件从同一提交归档。

Windows 联动压缩包放入同一提交的 `tools/prelude-playback.ps1`、`tools/prelude-session.ps1`、[联动说明](../tools/联动说明.md)、`NOTICE` 和 `LICENSE`，保留 `tools` 目录，并放入同批次 `Prelude-v1.0.0.eext`。用户只需将其中的 EEXT 导入扩展管理器。脚本自愿运行，不导入原版扩展，不修改权限。静态教程按[站点构建步骤](manual/publishing.md)构建，压缩包内以 `Prelude/` 为根目录。用本机静态服务器访问 `/Prelude/`。全部归档加入校验清单。

## 标签、草稿与发布

- **保留历史**　替换尚未发布的旧候选前，先在私有位置备份原标签对象与提交、草稿说明、附件和校验清单。复核可恢复后再更新待发布引用。已对外发布的版本保留原标签，修正内容使用新版本号。
- **检查提交**　在选定的干净检出核对 `git status --short` 和 `git rev-parse HEAD`。创建新标签时，`python3 src/tools/version.py tag` 只创建本地附注标签，已存在时不会移动。用 `git rev-parse 'v1.0.0^{commit}'` 对照源码归档、构建记录和经审核的提交。
- **私有草稿**　[草稿工作流](../.github/workflows/release.yml)由版本标签触发。核对该提交对应的 Actions 结果、附件文件名和下载摘要。私有草稿中列明适用环境、独立安装方式、已知限制、测试证据与恢复步骤，不沿用旧包下载信息。
- **公开前确认**　检查[扩展广场规范](https://prodocs.lceda.cn/cn/api/guide/extensions-marketplace.html)、[教程部署条件](manual/publishing.md)及审核所需的访问权限。仓库公开、教程上线、Release 发布及扩展广场提交均待维护者确认。
