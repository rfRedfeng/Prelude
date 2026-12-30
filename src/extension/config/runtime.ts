import type { Plugin } from 'esbuild';
import { exampleLayouts } from './example-layouts.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../../lab/spice-mcu/', import.meta.url));
const parts = resolve(process.env.COSIM_PART_DIR || resolve(base, '../single-package-experiment/up'));
const diagnostics = resolve(base, '../debug-engines');
const pins = JSON.parse(readFileSync(new URL('../../kernel/debug-assets.json', import.meta.url), 'utf8'));
const f429 = true;
const emu = resolve(process.env.ESP_EMU_DIR || resolve(base, 'emu'));
function verified(path: string, hash: string) {
	const bytes = readFileSync(path);
	if (createHash('sha256').update(bytes).digest('hex') !== hash)
		throw new Error(`资源校验失败 ${path}`);
	return bytes;
}

export const runtime: Plugin = {
	name: 'embedded-esp',
	setup(build) {
		build.initialOptions.define = { ...build.initialOptions.define, COSIM_PIN_ENGINES: 'true', COSIM_F429: String(f429),
			COSIM_DEBUG: 'true', PRELUDE_COMPAT: String(process.env.PRELUDE_PROFILE === 'compat') };
		if (process.env.COSIM_SIMULIDE_ENTRY || process.env.COSIM_SIMULIDE_ROLLBACK || process.env.COSIM_SIMULIDE_DIR)
			throw new Error('独立构建不读取原扩展。请移除 COSIM_SIMULIDE_* 环境变量');
		build.onResolve({ filter: /^esp-protocol$/ }, () => ({ path: resolve(parts, 'vendor/esp_cosim_pb.js') }));
		build.onLoad({ filter: /esp_cosim_pb\.js$/ }, ({ path }) => ({
			contents: verified(path, 'd9f682c98831989316d09790c242d7134b5f8f9a070d819acfc807a8f378a055'),
			loader: 'js',
		}));
		build.onResolve({ filter: /^esp-emu$/ }, () => ({ path: resolve(emu, 'esp_emu.js') }));
		build.onLoad({ filter: /esp_emu\.js$/ }, ({ path }) => ({
			contents: verified(path, '693a81d2bd32d68bef108ff2b5e833950abfc5da4cc9feefecb94ac69130506d'),
			loader: 'js',
		}));
		build.onEnd(async (result) => {
			if (result.errors.length)
				return;
			const wasm = verified(resolve(emu, 'esp_emu_bg.wasm'), 'aa821b374753aa967163956c3554309bb265621bc3eace8a94631058f7c67a94');
			const license = verified(resolve(emu, 'LICENSE'), '2479c504896f5ab5ec061a0faf44ddb18411694ec69bb6294c01cc0d619db3ed');
			const image = verified(resolve(base, '../c3-core/lamps/leds.bin'), 'fad43fd7c070e5ce347748c798113fd931cc3944521c96cc9f84e0bbbbd0ef1c');
			const dir = build.initialOptions.outdir!;
			mkdirSync(dir, { recursive: true });
			{
				const assets: Record<string, string> = JSON.parse(readFileSync(new URL('../../kernel/families/assets.json', import.meta.url), 'utf8'));
				Object.assign(assets, JSON.parse(readFileSync(new URL('../../kernel/machine/assets.json', import.meta.url), 'utf8')));
				for (const name of ['STM32-EMU-LICENSE.txt', 'PAKO-LICENSE.txt'])
					writeFileSync(resolve(dir, name), readFileSync(new URL('../../kernel/machine/' + name, import.meta.url)));
				for (const [file, digest] of Object.entries(assets))
					writeFileSync(resolve(dir, file), verified(resolve(diagnostics, file), digest));
				writeFileSync(resolve(dir, 'ST-PIN-LICENSE.txt'), readFileSync(new URL('../../kernel/families/ST-PIN-LICENSE.txt', import.meta.url)));
				const c3 = resolve(base, '../c3-core');
				const uart = resolve(process.env.COSIM_UART_DIR || resolve(base, '../mqtt-thermal'));
				writeFileSync(resolve(dir, 'mqtt-at.bin'), verified(resolve(uart, 'at.bin'), '4e5966f5aa3e261700019311118632f45819529492cae32aff5609a026faf309'));
				writeFileSync(resolve(dir, 'mqtt-map.bin'), verified(resolve(uart, 'map.bin'), '633feb065378c91a09e3956b6005331a6cd14a7325379ab7efa079f9a8a3d332'));
				writeFileSync(resolve(dir, 'mqtt-text.bin'), verified(resolve(uart, 'text.bin'), '579d628a8a91bab376be177e0e3f9aa96f01f6c4d4a8db9ce74aa16caefe1273'));
				const lock = readFileSync(new URL('../../REBUILD-INPUTS.sha256', import.meta.url), 'utf8').split('\n');
				for (const file of ['thermal.bin', 'pwm-layout-c3.bin', 'cat-typing-c3.bin', 'f429-bus-display.bin']) {
					const digest = lock.find(row => row.endsWith('  lab/prelude-examples/' + file))?.slice(0, 64);
					if (!digest) throw Error('缺少示例摘要 ' + file);
					writeFileSync(resolve(dir, file), verified(resolve(base, '../prelude-examples', file), digest));
				}
				writeFileSync(resolve(dir, 'c3.wasm'), verified(resolve(diagnostics, 'c3.wasm'), pins['c3.wasm']));
				writeFileSync(resolve(dir, 'c3.rom'), verified(resolve(c3, 'c3.rom'), '19ac22e08707df926fb0cf4c54795d4067b983fae8635f396ded173a6d78fc3c'));
				writeFileSync(resolve(dir, 's3.rom'), verified(resolve(base, '../c3-core/s3.rom'), 'c0ce0f338d1de1bdc6efbef1591779a2a42c1ab7d759d3c6ae8ae63a7dd34cfd'));
				writeFileSync(resolve(dir, 's3.wasm'), verified(resolve(diagnostics, 's3.wasm'), pins['s3.wasm']));
				const stm = resolve(base, '../stm32-f1/hal');
				writeFileSync(resolve(dir, 'stm32f103.wasm'), verified(resolve(diagnostics, 'stm32f103.wasm'), pins['stm32f103.wasm']));
				writeFileSync(resolve(dir, 'stm32f1-density.wasm'), verified(resolve(stm, 'stm32f1-density.wasm'), '212dad94c5d504cf80c2f4f7a9243681f921acfaddfbd44b0ad906af5cc508b2'));
				writeFileSync(resolve(dir, 'thermal-stm32f103.bin'), verified(resolve(stm, 'hal.bin'), '32fb95b9d182cc5e8fe8e3039c07c4bd01b10b77295a706a2bf4caa425556171'));
				writeFileSync(resolve(dir, 'STM32-LICENSE'), verified(resolve(stm, 'STM32-LICENSE'), 'c8083e4da584b3b47dcccee6f07af76bdcac9b355cf356190abb7c9654519397'));
				writeFileSync(resolve(dir, 'STM32-HAL-LICENSE'), verified(resolve(stm, 'driver/LICENSE.md'), 'dff179cfe1405dc3381dc6865bf4a5173b35605b65694d73356b01aaec1f09f1'));
				writeFileSync(resolve(dir, 'STM32-DEVICE-LICENSE'), verified(resolve(stm, 'device/License.md'), 'b645e89bbfb6accf914cf7adca011712bf90055391fdd55f2af6439d98aa36d4'));
				writeFileSync(resolve(dir, 'ARM-CMSIS-LICENSE'), verified(resolve(stm, 'cmsis/LICENSE.txt'), 'b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1'));
				writeFileSync(resolve(dir, 'STM32-NOTICE.txt'), 'STM32F1-emulator 1ac029b74482a3dd74ccddd6b42fd2a18dc96741 (MIT) modified CPU, instruction fusion disabled, per-instance EDA-Cosim MMIO and STM32F103 memory sizes. Firmware built with STM32F1 HAL v1.1.10, CMSIS Device F1 v4.3.5 and Arm CMSIS 5.9.0. HSI 8 MHz functional time only.');
				if (f429) {
					const course = resolve(base, '../stm32-f4');
					const demos = {
						'normal': '03ec759e0b08fe736ddc3a7cac060bb835f2f0602add9a78951b035df2b32ffc',
						'one-output': '490e07599f96e49299b6bd9dc7190b82f21b3503cd2c85e4506c207b4c916954',
						'corrupt': '16a6432fb5bb1002148c516499e49a63e63c41aed03332e087ff18b4b16d8874',
						'sensor': '431fd9561adf9cee6d5d8083023d9aa47d059e037b83fb4b4627b5b734577498',
					};
					const labels = {
						sum_written: '加法写回', max_written: '最大值写回', copy_returned: 'C 函数返回',
						sum5: '第五个参数', about_to_return: '比较标志', sum_returned: '求和返回',
						alternate: '双灯切换', before_svc: '执行 SVC 前', supervisor: '异常入口', finished: '异常返回',
					};
					for (const [id, hash] of Object.entries(demos)) {
						writeFileSync(resolve(dir, 'f429-' + id + '.bin'), verified(resolve(course, id + '.bin'), hash));
						if (id !== 'normal') continue;
						// The three versions differ in behavior but preserve symbol layout.
						const symbols = verified(resolve(course, id + '.nm'), '8b64048163cd4ddba512dcaf645b3d08f8118fa9649a615609495f4955099089');
						writeFileSync(resolve(dir, 'f429-normal.nm'), symbols);
						const table = new Map(symbols.toString().trim().split(/\r?\n/).map(line => {
							const [pc, , name] = line.split(/\s+/);
							return [name, Number.parseInt(pc, 16)] as const;
						}));
						const points = Object.entries(labels).map(([name, label]) => {
							const address = table.get(name);
							if (!address || address % 2) throw Error('示例固件缺少停点 ' + name);
							return { label, address };
						});
						writeFileSync(resolve(dir, 'f429-points.json'), JSON.stringify(points));
					}
					writeFileSync(resolve(dir, 'stm32f429.wasm'), verified(resolve(course, 'stm32f429.wasm'), '78181fcdf81c416ed6433bb80533be3faaf75b619bad4d45c884f422a4256d6d'));
					writeFileSync(resolve(dir, 'stm32f4-density.wasm'), verified(resolve(course, 'stm32f4-density.wasm'), 'aaa08c1793a36359a799c36cec0f59bf18202493f18ba77ae4c0084e2a857c64'));
					writeFileSync(resolve(dir, 'STM32F429-LICENSE'), verified(resolve(course, 'STM32-LICENSE'), 'c8083e4da584b3b47dcccee6f07af76bdcac9b355cf356190abb7c9654519397'));
					writeFileSync(resolve(dir, 'STM32F429-NOTICE.txt'), 'STM32F1-emulator 1ac029b74482a3dd74ccddd6b42fd2a18dc96741 (MIT). Modified integer Thumb interpreter for STM32F407 and STM32F429 teaching. MMIO, privilege and exception adaptations. No FPU or CCM.');
				}
				writeFileSync(resolve(dir, 'thermal-s3.bin'), verified(resolve(base, '../thermal-s3/temperature-led-s3.bin'), '9daa16ab5d61bfccc3f17c8fda1a7c497d0640a6b960703e57dae2b6a66d4db2'));
				writeFileSync(resolve(dir, 'C3-LICENSE'), verified(resolve(c3, 'build/LICENSE'), '9de2fd8155bb09da4f50be6e5eb0688bfbcc4808e9a94f7713145a321d52a396'));
				writeFileSync(resolve(dir, 'C3-NOTICE.txt'), 'Modified esp32sim https://github.com/mikroverk/esp32sim/tree/60e94fc398c7435fa393fff00d0f5fc1f31202f5 (MIT). C3 and S3 MMIO yielding, S3 dual-core scheduling, pin-level I2C0 and UART1 (8N1). ESP32-C3 rev3 and ESP32-S3 rev0 ROM ELFs from https://github.com/espressif/esp-rom-elfs (Espressif Systems, Apache 2.0, see ESP-EMU-LICENSE).');
				const inputs = resolve(dir, 'inputs');
				mkdirSync(inputs, { recursive: true });
				writeFileSync(resolve(inputs, 'esp_emu.js'), verified(resolve(emu, 'esp_emu.js'), '693a81d2bd32d68bef108ff2b5e833950abfc5da4cc9feefecb94ac69130506d'));
				writeFileSync(resolve(inputs, 'esp_cosim_pb.js'), verified(resolve(parts, 'vendor/esp_cosim_pb.js'), 'd9f682c98831989316d09790c242d7134b5f8f9a070d819acfc807a8f378a055'));
			}
			// The desktop host loads isolated files, so encode each window's
			// slot in its template just like the firmware inspector.
			{
				const template = readFileSync(new URL('../iframe/firmware.html', import.meta.url), 'utf8');
				if (!template.includes('const slot=0;') || !template.includes('const logOnly=false;'))
					throw new Error('缺少器件面板或独立日志模板');
				const log = template.replace('const logOnly=false;', 'const logOnly=true;');
				for (let slot = 0; slot < 16; slot++) {
					const index = `const slot=${slot};`;
					writeFileSync(resolve(dir, `log-${slot}.html`), log.replace('const slot=0;', index));
					if (slot) writeFileSync(resolve(dir, `panel-${slot}.html`), template.replace('const slot=0;', index));
				}
			}
			{
				for (const name of ['mqtt', 'com']) {
					const template = readFileSync(new URL(`../iframe/${name}.html`, import.meta.url), 'utf8');
					for (let slot = 0; slot < 16; slot++)
						writeFileSync(resolve(dir, `${name}-${slot}.html`), template.replace('const slot=0;', `const slot=${slot};`));
				}
			}
			writeFileSync(resolve(dir, 'example-layouts.json'), JSON.stringify(await exampleLayouts()));
			writeFileSync(resolve(dir, 'cpu.wasm'), wasm);
			writeFileSync(resolve(dir, 'sht31.wasm'), verified(resolve(parts, 'sht31.wasm'), 'b1f4a6ef721268c8d3de248ee7cf4546917f603d8620a58cc40c6325656a4552'));
			writeFileSync(resolve(dir, 'sensor.bin'), verified(resolve(base, '../c3-core/demo/environment.bin'), '6b45a33e137e6640a91c9242870fe3db4d26a2eb0d61ae4f53daac14c5564ec8'));
			writeFileSync(resolve(dir, 'leds.bin'), image);
			writeFileSync(resolve(dir, 'ESP-EMU-LICENSE'), license);
			writeFileSync(resolve(dir, 'NOTICE.txt'), 'Includes esp-emulator CPU, SHT31, protocol bindings and sensor demo firmware v1.2.0 (https://github.com/espressif/esp-emulator), Apache-2.0, and a local teaching image.\n');
			const assets = readdirSync(dir).filter(id => id === 'example-layouts.json' || /[.](bin|wasm|rom)$/.test(id)).sort().map(id => ({
				id, sha256: createHash('sha256').update(readFileSync(resolve(dir, id))).digest('hex'),
			}));
			const manifest = JSON.parse(readFileSync(new URL('../extension.json', import.meta.url), 'utf8'));
			writeFileSync(resolve(dir, 'resources.json'), JSON.stringify({
				version: manifest.version, profile: process.env.PRELUDE_PROFILE ?? 'development', assets,
			}));
		});
	},
};
