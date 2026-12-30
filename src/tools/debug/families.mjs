import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { familyPackages } from '../../kernel/families/index.ts';

const root = new URL('../../', import.meta.url);
const dir = new URL('lab/debug-engines/', root);
const template = JSON.parse(readFileSync(new URL('core/circuit/examples/button.json', root)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digests = new Map();
const write = (file, object) => writeFileSync(file, JSON.stringify(object, null, 2) + '\n');
const index = {};
for (const { device, target, backend } of familyPackages()) {
  const stm = target.id.startsWith('stm32');
  const key = stm ? target.id.slice(5) : backend.assets[0].split('.')[0];
  const circuit = structuredClone(template);
  const part = circuit.parts.find(p => p.uid === 'U1');
  part.profile = device.id;
  const nets = { VDD: '3V3', NRST: '3V3', EN: '3V3', GND: 'GND', EP: 'GND', PA0: 'KEY', PA5: 'LIGHT' };
  part.terminals = Object.fromEntries(device.pins.map(p => [p.role, nets[p.role] ?? null]));
  if (!stm) circuit.parts = [part];
  const firmware = [{ uid: part.uid, asset: key + '.bin', target: target.id, engine: target.engine }];
  const resources = [...backend.assets, firmware[0].asset].map(id => {
    if (!digests.has(id)) digests.set(id, hash(readFileSync(new URL(id, dir))));
    return { id, sha256: digests.get(id) };
  });
  write(new URL(key + '.json', dir), circuit);
  write(new URL(key + '.assets.json', dir), { version: 1, firmware, resources });
  index[key] = { target: target.id, profile: device.id, engine: target.engine, scope: backend.limitations };
}
write(new URL('families.json', dir), index);
const pins = Object.fromEntries([...digests].filter(([file]) => !file.endsWith('.bin')));
const file = new URL('kernel/families/assets.json', root);
if (process.argv.includes('--write-pins')) write(file, pins);
else if (JSON.stringify(JSON.parse(readFileSync(file))) !== JSON.stringify(pins)) throw Error('调试资源摘要变化');
console.log(Object.keys(index).length, 'family fixtures ready');

// Build the human-readable index from the same tables as the model registry.
const table = JSON.parse(readFileSync(new URL('kernel/families/stm32.json', root)));
const esp = JSON.parse(readFileSync(new URL('kernel/families/esp.json', root)));
const keys = Object.keys(table);
const size = family => keys.filter(key => key.startsWith(family)).length;
const doc = [
  '# Prelude 调试开发版 · 型号清单', '',
  '[返回教程](README.md) · 在终端运行 `node tools/debug/demo.mjs f411ce`，把最后一项换成下表的参数。', '',
  '## 目标与验证范围', '',
  '每行对应一个调试配置。STM32 以型号前缀区分 Flash、主 SRAM 和一套选定封装。' +
    '同名芯片的其他封装、外设和不同硅版本需另行核对。ESP 按具体 SoC 选择 ROM 与引擎。', '',
  '| 参数 | 目标 | 已验证示例 |',
  '| --- | --- | --- |',
  '| f103 | STM32F103C8 | HAL 温控灯，I²C1 与 GPIO |',
  '| f429 | STM32F429IG | 课堂程序，主存求和与 SVC |',
  '| c3 | ESP32-C3 | 单核温控灯 |',
  '| s3 | ESP32-S3 | 双核温控灯 |',
  ...esp.map(m => '| ' + m.key + ' | ' + m.name + ' · ' + m.arch + ' | ROM 启动，UART0 输出 Hello world' +
    (m.key === 'p4' ? '，核 1 仍在复位' : '') + ' |'),
  '', '## STM32 通用 GPIO 实验', '',
  '新增 F1 ' + size('f1') + ' 个、F4 ' + size('f4') + ' 个。先用 MCU 列筛选模型。包内同名 BIN 对应 PA0 输入和 PA5 输出。' +
    '引脚列来自 [ST 开放引脚数据](https://github.com/STMicroelectronics/STM32_open_pin_data)，标注的是选定封装的位置。虚拟转接请按信号名映射。' +
    '主 SRAM 列为此模型开放的连续区间，不含独立 CCM。', '',
];
for (const line of new Set(keys.map(key => key.slice(0, 4)))) {
  doc.push('### STM32' + line.toUpperCase(), '', '| 参数 | MCU | Flash / KiB | 主 SRAM / KiB | 参考封装 | PA0 | PA5 |',
    '| --- | --- | ---: | ---: | --- | --- | --- |');
  for (const key of keys.filter(key => key.startsWith(line))) {
    const [flash, ram, pkg, a0, a5] = table[key];
    doc.push('| ' + [key, index[key].target.toUpperCase(), flash, ram, pkg, a0, a5].join(' | ') + ' |');
  }
  doc.push('');
}
writeFileSync(new URL('型号清单.md', import.meta.url), doc.join('\n'));
