// The manual lists exactly the physical packages advertised by the assembler.
import { readFileSync, writeFileSync } from 'node:fs';
import { capabilities } from '../../cli/index.mjs';
const path = new URL('../../../docs/manual/stm32.md', import.meta.url);
const source = readFileSync(path, 'utf8');
const rows = capabilities().devices
  .filter(d => d.mpn?.startsWith('STM32') && d.lcsc)
  .sort((a, b) => a.mpn.localeCompare(b.mpn, 'en'))
  .map(d => `| ${d.mpn} | ${d.lcsc} | ${d.footprint} | ${d.imageLimit / 1024} | ${d.sramBytes / 1024} |`);
const block = /<!-- stm32:start -->[\s\S]*?<!-- stm32:end -->/;
if (!block.test(source) || !rows.length) throw Error('缺少登记表或手册占位符');
const output = source.replace(block, [
  '<!-- stm32:start -->', '| 型号 | 立创料号 | 封装 | Flash (KiB) | 主 SRAM (KiB) |',
  '| --- | --- | --- | ---: | ---: |', ...rows, '<!-- stm32:end -->',
].join('\n'));
if (process.argv.includes('--write')) writeFileSync(path, output);
else if (source !== output) throw Error('请运行 node tools/prelude/stm32.mjs --write 同步手册');
