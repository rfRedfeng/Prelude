# 维护与发布文档站

Markdown、首页组件和开发例程在 `docs/manual/`，静态网站由 VitePress 生成。搜索索引随网站提供。独立扩展包、编译器、ROM 和固件均无需放入网站。

## 本地预览

在仓库根目录用 Node.js 24.14+ 的 24.x 执行。开发服务器用于编辑时即时预览。

```bash
npm --prefix docs/manual ci --ignore-scripts
npm --prefix docs/manual run dev
```

构建后检查部署子路径、导航、图片和开发例程。以下命令在 Bash 执行，根域名部署时把 `/Prelude/` 改成 `/`。预览网址以终端输出为准。

```bash
export DOCS_BASE=/Prelude/
node docs/manual/examples/sensor.mjs
node docs/manual/examples/engine.mjs
npm --prefix docs/manual run build
node docs/manual/.vitepress/check.mjs
npm --prefix docs/manual run preview
```

静态目录为 `docs/manual/.vitepress/dist/`。如果单独托管，保留这个目录下的全部文件和目录层次。不要直接用 `file://` 打开入口，使用静态服务器访问。移动到其他子路径时按新的 `DOCS_BASE` 重建，并核对图标、搜索和锚点。

## GitHub Pages 部署

[Prelude 文档工作流](https://github.com/rfRedfeng/Prelude/blob/main/.github/workflows/docs.yml)检查 PR 和 `main` 推送。仓库私有时只运行构建与测试，不运行 Pages 部署。GitHub 提醒即使仓库为私有，Pages 内容也可能公开访问。详见 [GitHub Pages 发布来源](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)。

1. 确认仓库和文档均可公开后，在 **Settings → Pages** 将 Source 设为 **GitHub Actions**。建议为 `github-pages` 环境指定仅允许默认分支部署。
2. 首次部署在 **Actions → Prelude 文档 → Run workflow** 选择默认分支，明确勾选「已确认公开发布本次教程」。未勾选时只做构建。工作流按 Pages 提供的路径生成站点，上传静态目录后自动部署。
3. 根据部署结果中的网址打开主页。试用导航、两次 29 °C 的逻辑示意、搜索「示波器」和跳转到示例工程。确认可达后再在扩展广场和 GitHub 首页使用该入口。项目默认地址预计为 `https://rfredfeng.github.io/Prelude/`，实际地址以部署结果为准。
4. 如后续需要每次推送 `main` 自动部署，在仓库的 **Settings → Secrets and variables → Actions → Variables** 添加变量 `PRELUDE_PAGES_AUTO`，值为 `true`。删除该变量即可恢复手动确认。若需纠正文档，先修订默认分支，再重新构建和部署。

部署子路径和构建目录参见 [VitePress 部署说明](https://vitepress.dev/guide/deploy#github-pages)。

## 新增一篇教程

在 `docs/manual/` 新建 Markdown，用一个一级标题说明任务。写清准备条件、操作、预期结果、故障对照和恢复方式。手册页之间使用相对 Markdown 链接。在 `docs/manual/.vitepress/config.mts` 中添加导航。引擎和器件教程应尽量引用可执行源码，避免维护重复代码。
