import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Include erased type dependencies. A passing runtime smoke test alone cannot detect them.
test('核心和芯片包的依赖闭包不包含插件、CLI、验收逻辑和宿主模块', () => {
  const queue = new Set(['kernel/sdk.ts', 'kernel/port.ts']);
  for (const dir of ['core', 'kernel/stm32f1', 'kernel/stm32f4', 'kernel/esp']) {
    if (!existsSync(join(root, dir))) continue;
    for (const item of readdirSync(join(root, dir), { recursive: true })) {
      if (item.endsWith('.ts')) queue.add(join(dir, item));
    }
  }
  for (const file of queue) {
    const source = readFileSync(join(root, file), 'utf8');
    const imports = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"]+)['"]/g;
    for (const [, path] of source.matchAll(imports)) {
      const edge = file + ' → ' + path;
      assert.ok(path.startsWith('.'), edge);
      const dependency = relative(root, resolve(root, dirname(file), path));
      assert.ok(['core', 'kernel', 'sensor-sdk'].includes(dependency.split(sep)[0]), edge);
      assert.ok(existsSync(join(root, dependency)), edge);
      if (!dependency.endsWith('.json')) queue.add(dependency);
    }
  }
});
