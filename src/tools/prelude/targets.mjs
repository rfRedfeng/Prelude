// Generate the manual from exactly the capabilities exposed to CLI and MCP clients.
import { readFileSync, writeFileSync } from 'node:fs';
import { capabilities } from '../../cli/index.mjs';

const path = new URL('../../../docs/manual/chips.md', import.meta.url);
const source = readFileSync(path, 'utf8');
const { devices, experimental } = capabilities();
// The CLI retains historical MPN labels for compatibility. Use the public
// library category here without changing the target or the processor ID.
const examples = new Set(['st.stm32f103c8.virtual.v1', 'st.stm32f429ig.virtual.v1']);
const rows = ['<!-- targets:start -->', '', '### 基础主控、示例模块与转接', '',
  '| 目标 ID | 型号 | 商城料号或类别 | 引擎 |', '| --- | --- | --- | --- |'];
for (const d of devices.filter(d => d.category === 'mcu').sort((a, b) => a.mpn.localeCompare(b.mpn, 'en'))) {
  const example = examples.has(d.id);
  const model = example ? d.mpn.split(' · ')[0] : d.mpn;
  const source = example ? '示例模块' : d.lcsc || '虚拟转接';
  rows.push('| `' + d.target + '` | ' + model + ' | ' + source + ' | `' + d.engine + '` |');
}

const labels = { esp32: 'ESP 调试转接', stm32: 'STM32 通用 GPIO 转接', stm32Machine: 'STM32 整机' };
for (const [key, { targets }] of Object.entries(experimental)) {
  const group = id => id.startsWith('stm32') ? id.slice(5, key === 'stm32' ? 9 : 7).toUpperCase() : 'ESP32';
  const groups = Map.groupBy([...targets].sort(), group);
  rows.push('', '### ' + (labels[key] || key) + '（' + targets.length + ' 项）', '',
    '| 系列 | 数量 | 目标 ID |', '| --- | ---: | --- |');
  for (const [family, ids] of groups)
    rows.push('| ' + family + ' | ' + ids.length + ' | ' + ids.map(id => '`' + id + '`').join('、') + ' |');
}
rows.push('', '<!-- targets:end -->');
const block = /<!-- targets:start -->[\s\S]*?<!-- targets:end -->/;
if (!block.test(source)) throw Error('缺少芯片清单占位符');
const output = source.replace(block, rows.join('\n'));
if (process.argv.includes('--write')) writeFileSync(path, output);
else if (source !== output) throw Error('请运行 node src/tools/prelude/targets.mjs --write 同步型号清单');

// The expandable list on the repository front page shares the same source.
const front = new URL('../../../README.md', import.meta.url);
const readme = readFileSync(front, 'utf8');
const packages = devices.filter(d => d.lcsc && d.mpn?.startsWith('STM32')).map(d => d.mpn).sort();
const families = Map.groupBy(packages, mpn => mpn.slice(5, 9));
const summary = ['<!-- packages:start -->', '', '| 系列 | 完整型号 |', '| --- | --- |'];
for (const [family, names] of families)
  summary.push('| ' + family + ' | ' + names.join('、') + ' |');
summary.push('', '<!-- packages:end -->');
const list = /<!-- packages:start -->[\s\S]*?<!-- packages:end -->/;
if (!list.test(readme) || !packages.length) throw Error('缺少首页型号表或封装登记');
const next = readme.replace(list, summary.join('\n'));
if (process.argv.includes('--write')) writeFileSync(front, next);
else if (readme !== next) throw Error('请运行 node src/tools/prelude/targets.mjs --write 同步首页型号');
