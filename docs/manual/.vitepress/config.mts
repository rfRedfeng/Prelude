import { defineConfig } from 'vitepress'

const repository = process.env.GITHUB_REPOSITORY
const repo = repository ? `https://github.com/${repository}` : undefined
const branch = process.env.DOCS_SOURCE_REF || 'main'

export default defineConfig({
  lang: 'zh-CN',
  title: 'Prelude',
  head: [['link', { rel: 'icon', href: (process.env.DOCS_BASE || '/') + 'prelude.svg' }]],
  description: '嵌入式固件与电路联算的使用手册',
  base: process.env.DOCS_BASE || '/',
  lastUpdated: false,
  srcExclude: ['node_modules/**'],
  themeConfig: {
    logo: '/prelude.svg',
    nav: [
      { text: '快速开始', link: '/quickstart' },
      { text: '开发者', link: '/developer' },
      { text: '路线图', link: '/roadmap' },
    ],
    socialLinks: repo ? [{ icon: 'github', link: repo }] : [],
    editLink: repo
      ? { pattern: `${repo}/edit/${branch}/docs/manual/:path`, text: '在 GitHub 上编辑此页' }
      : undefined,
    sidebar: [
      { text: '入门指南', items: [
        { text: '文档首页', link: '/' },
        { text: '安装与第一个实验', link: '/quickstart' },
      ] },
      { text: '使用手册', items: [
        { text: '芯片清单与登记制', link: '/chips' },
        { text: '固件编译与加载', link: '/firmware' },
        { text: '日志与指令调试', link: '/debug' },
        { text: '转换原理图与绑定器件', link: '/conversion' },
        { text: 'STM32 选型与固件', link: '/stm32' },
        { text: '器件、屏幕与测量', link: '/measure' },
        { text: 'V01 信号发生器', link: '/generator' },
        { text: '传感器与 SPI Flash', link: '/sensor-buses' },
        { text: 'CLI 与 Prelude MCP', link: '/headless' },
      ] },
      { text: '开发者指南', items: [
        { text: '接入共享组件', link: '/developer' },
        { text: '虚拟器件开发计划', link: '/roadmap' },
        { text: '维护与发布文档站', link: '/publishing' },
      ] },
    ],
    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    darkModeSwitchLabel: '配色',
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '文档导航',
    search: { provider: 'local', options: {
      miniSearch: { options: {
        tokenize: (text: string) => Array.from(
          new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(text),
        ).filter(word => word.isWordLike).map(word => word.segment),
      } },
      locales: { root: { translations: {
        button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
        modal: {
          displayDetails: '显示详细列表',
          resetButtonTitle: '清除搜索',
          backButtonTitle: '返回',
          noResultsText: '没有找到结果',
          footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
        },
      } } },
    } },
  },
})
