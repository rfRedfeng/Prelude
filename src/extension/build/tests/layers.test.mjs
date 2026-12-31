import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../../src/', import.meta.url);
function inspect(file) {
	const source = ts.createSourceFile(file, readFileSync(new URL(file, root), 'utf8'), ts.ScriptTarget.Latest, true);
	const imports = [];
	const editor = [];
	function visit(node) {
		if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) || (ts.isExportDeclaration(node) && !node.isTypeOnly)) {
			if (node.moduleSpecifier)
				imports.push(node.moduleSpecifier.text);
		}
		if (ts.isIdentifier(node) && node.parent?.name !== node && ['eda', 'document', 'window'].includes(node.text))
			editor.push(node.text);
		ts.forEachChild(node, visit);
	}
	visit(source);
	return { imports, editor };
}

test('算法与电路运行时不依赖 EDA 编辑器、界面、MCP 或验收用例', () => {
	const files = ['circuit', 'board', 'coordinator', 'bindings', 'session', 'readings', 'timed-runtime', 'adjustments', 'standalone', 'port-engine', 'port-feedback', 'port-session', 'simulide-components', 'replay-ports', 'firmware', 'environment', 'registry', 'observation', 'report'].map(n => `${n}.ts`);
	for (const file of readdirSync(new URL('signals/', root)).filter(f => f.endsWith('.ts')))
		files.push(`signals/${file}`);
	for (const file of files) {
		const { imports, editor } = inspect(file);
		assert.deepEqual(editor, [], file);
		for (const path of imports)
			assert.doesNotMatch(path, /\/(index|controller|automation|remote|acceptance|native|sheet|monitor|panel-channel|binding-panel|engine-router)\.ts$/, file);
	}
});

test('插件入口和消息传输不直接组装 MCU 或执行电路求解', () => {
	for (const file of ['index.ts', 'automation.ts', 'remote.ts']) {
		for (const path of inspect(file).imports)
			assert.doesNotMatch(path, /\/(signals\/|circuit\.|session\.|timed-runtime\.|legacy-runtime\.)/, file);
	}
});

test('引脚层和 F103 运行内核无法导入传感器、仪器、图纸或插件状态', () => {
	const paths = [
		['signals/pin-channel.ts', ['../../../core/solver/pin-channel.ts']],
		['../../core/solver/pin-channel.ts', []],
		['../../kernel/port.ts', []],
		['../../kernel/stm32f1/hal/chip.ts', ['../../port.ts', '../target.ts', './pins.ts', './i2c.ts']],
		['../../kernel/stm32f1/hal/pins.ts', []],
		['../../kernel/stm32f1/hal/i2c.ts', []],
		['../../kernel/stm32f1/target.ts', ['../stm32/image.ts', '../stm32/parts.ts']],
	];
	for (const [file, allowed] of paths) {
		const { imports, editor } = inspect(file);
		assert.deepEqual(editor, [], file);
		for (const path of imports) assert.ok(allowed.includes(path), `${file} → ${path}`);
	}
});
