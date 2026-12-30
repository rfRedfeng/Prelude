// Convert the pinned wasm-bindgen ES module into a per-chip closure at build time.
// No eval, dynamic imports, firmware patches or high-level emulator.js at runtime.
import { createHash } from 'node:crypto';
import { readFile, writeFile, copyFile } from 'node:fs/promises';

const out = new URL('../../lab/stm32-f1/', import.meta.url);
async function checked(name, sha) {
	const data = await readFile(new URL('package/pkg/' + name, out));
	if (createHash('sha256').update(data).digest('hex') !== sha)
		throw Error('stm32f1-emu@3.3.0 文件摘要不匹配 ' + name);
	return data;
}
const glue = await checked('stm32_bluepill_wasm.js', 'd9cba68ecd6aae2ca5f90ffc79634b0be6df69b573b42862e2953d4bba6a8b1a');
const wasm = await checked('stm32_bluepill_wasm_bg.wasm', '1ba565aaff5a60cdf8c03ac4d75de3ae0c8d240a3c1ce699d14b1fc9c179ab4c');
const api = ['init', 'rustcpu_init', 'rustcpu_load', 'rustcpu_run', 'rustcpu_fault', 'rustcpu_regs',
	'rustcpu_write_tap', 'rustcpu_take_writes', 'process_batch', 'periph_read', 'gpio_set_input',
	'gpio_take_pin_events'];
const source = glue.toString().split('async function __wbg_init(')[0].replace(/^export function /gm, 'function ');
if (!source.includes('function initSync(') || source.includes('import.meta'))
	throw Error('无法隔离 wasm-bindgen 实例');
await writeFile(new URL('instantiate.mjs', out), [
	'export function instantiate(module) {', source, 'initSync({ module });',
	'return { ' + api.join(', ') + ' };', '}', '',
].join('\n'));
await writeFile(new URL('stm32f1.wasm', out), wasm);
await copyFile(new URL('package/pkg/LICENSE', out), new URL('LICENSE.stm32f1', out));
