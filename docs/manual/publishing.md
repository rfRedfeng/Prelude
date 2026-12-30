# 维护与发布文档站

本手册的 Markdown 位于仓库 `docs/manual/`。GitHub 可直接浏览这些源文件，VitePress 还会生成带侧边栏、本地搜索和页内目录的静态网站。

## 本地预览

在仓库根目录用 Node.js 24 执行。

```bash
npm --prefix docs/manual ci --ignore-scripts
npm --prefix docs/manual run dev
```

检查正式产物时，执行下面两条。静态站生成在 `docs/manual/.vitepress/dist/`。

```bash
npm --prefix docs/manual run build
npm --prefix docs/manual run preview
```

## 用 GitHub Pages 发布

1. 在准备承载文档的 GitHub 仓库里，打开 **Settings → Pages**，将 Source 选为 **GitHub Actions**。
2. 将文档和 `.github/workflows/docs.yml` 合入默认分支。到 **Actions → Prelude 文档**，选择默认分支并运行工作流。
3. 在工作流部署完成后打开 `github-pages` 环境给出的地址。项目子路径由 Pages 配置提供，编辑链接取当前仓库及默认分支。

当前工作流会对涉及手册的拉取请求做构建检查。首次和后续上线由默认分支上的手动运行触发。源码、实验归档、芯片固件和 EEXT 都在静态输出目录之外。需要同步公开来源或二进制时，按仓库的发布流程单独审核。页面设置与子路径依据 [GitHub Pages 发布来源说明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)和 [VitePress 部署说明](https://vitepress.dev/guide/deploy#github-pages)。

## 写下一篇页面

在 `docs/manual` 新建 Markdown，用一个一级标题说明任务。给教程写准备条件、操作、预期结果和可诊断的反例。手册页之间使用相对 Markdown 链接。编辑 `docs/manual/.vitepress/config.mts` 将页面放到对应侧栏。合入前在本地检查目标页面和外链。
