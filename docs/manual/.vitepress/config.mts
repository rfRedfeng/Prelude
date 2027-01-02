import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitepress'

const repository = process.env.GITHUB_REPOSITORY || 'rfRedfeng/Prelude'
const repo = `https://github.com/${repository}`
const branch = process.env.DOCS_SOURCE_REF || 'main'
const { version } = JSON.parse(readFileSync(new URL('../../../src/extension/extension.json', import.meta.url), 'utf8'))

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
      { text: '实验', items: [
        { text: '01 温控灯', link: '/quickstart#温控灯教程' },
        { text: '02 PWM 与仪器', link: '/pwm' },
        { text: '03 双屏', link: '/displays' },
        { text: '04 三总线与 OLED', link: '/buses' },
        { text: 'MQTT 温控灯', link: repo + '/blob/' + branch + '/docs/reference/mqtt.md' },
      ] },
      { text: '兼容性', link: '/compatibility' },
      { text: '开发者', link: '/developer' },
      { text: 'v' + version, items: [
        { text: '下载与版本', link: `${repo}/releases` },
        { text: '反馈问题', link: `${repo}/issues/new/choose` },
        { text: '路线图', link: '/roadmap' },
      ] },
    ],
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: `${repo}/edit/${branch}/docs/manual/:path`, text: '在 GitHub 上编辑此页' },
    sidebar: [
      { text: '入门指南', items: [
        { text: '文档首页', link: '/' },
        { text: '安装与温控灯', link: '/quickstart' },
        { text: '从空白原理图到第一次联算', link: '/schematic' },
        { text: '允许外部交互与固件保存', link: '/external-interactions' },
        { text: 'PWM 与虚拟仪器', link: '/pwm' },
        { text: '普通原理图联算与模拟电路', link: '/analog' },
        { text: '电源入口、稳压器与数字电源', link: '/power' },
        { text: 'LCD 与 OLED 双屏', link: '/displays' },
        { text: 'F429 三总线与 OLED', link: '/buses' },
        { text: '兼容性与已知问题', link: '/compatibility' },
        { text: '故障排查', link: '/troubleshooting' },
      ] },
      { text: '测量与报告', items: [
        { text: '测量、扫描与波形对比', link: '/analysis' },
        { text: 'CLI、MCP 与自动交付', link: '/analysis-tools' },
      ] },
      { text: '控制与调参', items: [
        { text: '固件 PID 调参', link: '/pid-firmware' },
        { text: 'PID 串口调参', link: '/pid-device' },
        { text: '被控对象建模', link: '/plants' },
      ] },
      { text: '使用手册', items: [
        { text: '芯片清单与登记制', link: '/chips' },
        { text: '固件编译与加载', link: '/firmware' },
        { text: '日志与指令调试', link: '/debug' },
        { text: 'STM32 选型与固件', link: '/stm32' },
        { text: '器件、屏幕与测量', link: '/measure' },
        { text: 'V01 信号发生器', link: '/generator' },
        { text: '传感器与 SPI Flash', link: '/sensor-buses' },
        { text: '传感器供电电流', link: '/sensor-power' },
        { text: 'CLI 与 Prelude MCP', link: '/headless' },
      ] },
      { text: '开发者指南', items: [
        { text: '架构与开发流程', link: '/developer' },
        { text: '动手接入器件与引擎', link: '/components' },
        { text: '路线图与验收范围', link: '/roadmap' },
        { text: '维护与发布文档站', link: '/publishing' },
      ] },
    ],
    footer: { message: 'Prelude · 嵌入式仿真手册', copyright: 'Maplen.' },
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
