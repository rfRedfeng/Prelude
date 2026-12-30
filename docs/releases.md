# 版本与 GitHub Releases

产品标签用 `v主版本.次版本.修订号`。Git 保存源码、教程、三个公开示例工程及必要的图像。插件二进制保存在本机 `out/releases/`，对外分发经 GitHub Releases。尚未公开的同号开发包用摘要区分。

## 维护者流程

1. 在发行分支运行 `python3 src/tools/version.py` 核对扩展和两个 MCP 的版本。发布新版本时，按变更选择 `patch`、`minor` 或 `major`，只递增一次。同步 [CHANGELOG](../CHANGELOG.md)。扩展 SDK 的 npm 版本独立维护。
2. 按[构建说明](../src/README.md)在同一提交重建 EEXT，确认测试结果和跳过原因。运行 `python3 tools/release.py` 校验包内版本、类型、图标和许可文件。调试包加 `--debug`，与正式包隔离。目录已存在时脚本拒绝覆盖。
3. 核对来源、对应源码、打包资源和[分发条件](../licenses/README.md)。模拟测试、原生安装和实物验证分开记录。检查干净客户端上的安装、图页转换、三个示例和回退。
4. 合并到 `main` 后从干净检出运行 `python3 src/tools/version.py tag` 创建本地附注标签。推送选定标签后，[工作流](../.github/workflows/release.yml)运行源码检查，核对标签与三个版本，只创建 Release 草稿。
5. 维护者在草稿中附上已核准的 EEXT、SHA256SUMS、适用的完整对应源码和第三方声明。列出客户端版本、同 ID 覆盖提示、升级方式、已知限制和回退方法。复核后再发布。调试构建如需外发，应另行标明预发布。

在产物目录执行 `sha256sum -c SHA256SUMS`。Windows 可用 `Get-FileHash -Algorithm SHA256 .\\Prelude-vX.Y.Z.eext`。摘要用于核对下载内容，不代表已获得第三方分发授权。
