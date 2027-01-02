// Run against the site built with the same DOCS_BASE as the deployment.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('./dist/', import.meta.url))
const base = process.env.DOCS_BASE || '/'
const files = new Set(readdirSync(root, { recursive: true }))
const pages = new Map()
const read = file => readFileSync(join(root, file), 'utf8')
for (const file of files) {
  assert.doesNotMatch(file, /\.(?:eext|woff2?|ttf|otf|epro2?|wasm|bin|rom|elf|tgz|zip|map|env|log)$/i)
  if (file.endsWith('.html')) pages.set(file, read(file))
}
for (const page of ['index', 'quickstart', 'pwm', 'analog', 'power', 'analysis', 'plants', 'pid-firmware', 'pid-device', 'analysis-tools', 'displays', 'buses', 'compatibility', 'components', 'troubleshooting', 'external-interactions', 'sensor-power', 'sensor-buses'])
  assert.ok(pages.has(page + '.html'), '缺少手册页 ' + page)
const { name, uuid, version, engines } = JSON.parse(readFileSync(new URL('../../../src/extension/extension.json', import.meta.url)))
for (const value of [name, uuid, engines.eda]) {
  assert.ok(pages.get('compatibility.html').includes(value), '兼容清单与扩展清单不一致 ' + value)
}
assert.ok(pages.get('index.html').includes('v' + version), '首页版本不一致')
assert.ok(pages.get('quickstart.html').includes('Prelude-v' + version + '.eext'), '安装包版本不一致')
let count = 0
for (const [page, html] of pages) {
  for (const [, link] of html.matchAll(/<(?:a|img|link|script)\b[^>]*?\s(?:href|src)="([^"]+)"/g)) {
    const { origin, pathname, hash } = new URL(link, 'https://site.invalid' + base + page)
    if (origin !== 'https://site.invalid') continue
    assert.ok(pathname.startsWith(base), '路径超出站点目录 ' + link)
    const file = decodeURIComponent(pathname.slice(base.length)) || 'index.html'
    assert.ok(files.has(file), page + ' 引用了缺失文件 ' + file)
    if (hash && pages.has(file)) {
      const id = decodeURIComponent(hash.slice(1))
      assert.ok(pages.get(file).includes(`id="${id}"`), page + ' 锚点失效 ' + link)
    }
    count++
  }
}
console.log(`已核对 ${pages.size} 个 HTML 页面、${count} 个站内资源和链接，根路径 ${base}`)
