import type { Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../../lab/spice-mcu/', import.meta.url));
const parts = resolve(process.env.COSIM_PART_DIR || resolve(base, '../single-package-experiment/up'));
const kernel = process.env.COSIM_SIMULIDE_DIR && resolve(process.env.COSIM_SIMULIDE_DIR);
const original = process.env.COSIM_SIMULIDE_ENTRY;
const debugging = process.env.COSIM_DEBUG === '1';
if (debugging && !original) throw Error('调试内核需要集成版');
const diagnostics = resolve(base, '../debug-engines');
const pins = debugging ? JSON.parse(readFileSync(new URL('../../kernel/debug-assets.json', import.meta.url), 'utf8')) : undefined;
const f429 = process.env.COSIM_F429 === '1';
const emu = resolve(process.env.ESP_EMU_DIR || resolve(base, 'emu'));
const demo = resolve(process.env.COSIM_DEMO_BIN || resolve(base, 'leds.bin'));

function verified(path: string, hash: string) {
	const bytes = readFileSync(path);
	if (createHash('sha256').update(bytes).digest('hex') !== hash)
		throw new Error(`资源校验失败 ${path}`);
	return bytes;
}

// Prefer the snapshot-capable ESP build. Existing installation assets
// remain usable for flashing even when the optional exporter isn't present.
function espWasm(dir: string, name: string, originalHash: string, snapshotHash: string) {
	const full = resolve(dir, '../esp-flash-core', name);
	if (existsSync(full))
		return verified(full, snapshotHash);
	const source = resolve(dir, name);
	const bytes = readFileSync(source);
	const hash = createHash('sha256').update(bytes).digest('hex');
	if (hash !== originalHash && hash !== snapshotHash)
		throw new Error(`ESP 内核资源校验失败 ${name}`);
	return bytes;
}

// Local opt-in SimulIDE fork only. Keep the upstream ordinary-circuit
// handlers, timers and update semantics. The host router owns registration
// and both paths load the same verified engine asset from this package.
function ordinaryEngine(source: string) {
	const block = (from: string, until: string) => {
		const i = source.indexOf(from);
		const j = source.indexOf(until, i);
		if (i < 0 || j <= i)
			throw new Error('SimulIDE 入口结构不匹配');
		return source.slice(i, j);
	};
	return [
		'import factory from \'simulide-kernel\';',
		block('const DEBUG', 'function resolveUrl'),
		`async function ensureSimulideLoaded() {
			if (cachedModule) return cachedModule;
			const file = await eda.sys_FileSystem.getExtensionFile('dist/sim.wasm');
			if (!file) throw new Error('SimulIDE Wasm 缺失');
			cachedModule = await factory({ wasmBinary: new Uint8Array(await file.arrayBuffer()), locateFile: path => path });
			return cachedModule;
		}`,
		block('function extractCircuitPayload', 'export function activate'),
		'export default async function dispatch(eventType: SimEventType, props: any) {',
		block('switch (eventType)', '});\n\t\t\tbreak;'),
		'}',
	].join('\n');
}

export const runtime: Plugin = {
	name: 'embedded-esp',
	setup(build) {
		build.initialOptions.define = { ...build.initialOptions.define, COSIM_PIN_ENGINES: String(!!original), COSIM_F429: String(f429), COSIM_DEBUG: String(debugging) };
		if (!debugging) {
			build.onResolve({ filter: /\/kernel\/families\/index\.ts$/ }, () => ({ path: 'disabled', namespace: 'debug-families' }));
			build.onLoad({ filter: /.*/, namespace: 'debug-families' }, () => ({ contents: 'export const installFamilies = undefined' }));
		}
		if (f429 && !original)
			throw new Error('F429 联测需要本地集成入口');
		// With the course package disabled, don't resolve its dependency graph
		// or let top-level initializers leak into the original bundles.
		if (!f429) {
			build.onResolve({ filter: /\/stm32f4\/index\.ts$/ }, () => ({ path: 'disabled', namespace: 'f429' }));
			build.onLoad({ filter: /.*/, namespace: 'f429' }, () => ({ contents: 'export const installF429 = undefined' }));
		}
		if (original && !kernel)
			throw new Error('集成入口必须同时配置电气内核');
		build.onResolve({ filter: /^simulide-original$/ }, () => ({ path: 'simulide-original', namespace: 'upstream' }));
		build.onLoad({ filter: /.*/, namespace: 'upstream' }, () => ({
			contents: original ? ordinaryEngine(verified(original, '92569a6a31eb41fc72ea563e1f7d208d001523f4de73fc54997790529c9f0a22').toString()) : 'export default undefined',
			loader: 'ts',
		}));
		build.onResolve({ filter: /^simulide-kernel$/ }, () => ({ path: 'simulide-kernel', namespace: 'simulide' }));
		build.onLoad({ filter: /.*/, namespace: 'simulide' }, () => ({
			contents: kernel ? verified(resolve(kernel, 'sim.mjs'), 'd0f88b3441d8aafe8b0da5344f7a2a20e8c423ffdeee7b786ea2a4d98d6836f7') : 'export default undefined',
			loader: 'js',
		}));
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
		build.onEnd((result) => {
			if (result.errors.length)
				return;
			const wasm = verified(resolve(emu, 'esp_emu_bg.wasm'), 'aa821b374753aa967163956c3554309bb265621bc3eace8a94631058f7c67a94');
			const license = verified(resolve(emu, 'LICENSE'), '2479c504896f5ab5ec061a0faf44ddb18411694ec69bb6294c01cc0d619db3ed');
			const image = original
				? verified(resolve(base, '../c3-core/lamps/leds.bin'), 'fad43fd7c070e5ce347748c798113fd931cc3944521c96cc9f84e0bbbbd0ef1c')
				: verified(demo, '987fa6da30caee3c70b5b4b931c1698420fa242387860ccc73a4746a883e0e24');
			const dir = build.initialOptions.outdir!;
			mkdirSync(dir, { recursive: true });
			if (original) {
				if (debugging) {
					const assets: Record<string, string> = JSON.parse(readFileSync(new URL('../../kernel/families/assets.json', import.meta.url), 'utf8'));
					Object.assign(assets, JSON.parse(readFileSync(new URL('../../kernel/machine/assets.json', import.meta.url), 'utf8')));
					for (const name of ['STM32-EMU-LICENSE.txt', 'PAKO-LICENSE.txt'])
						writeFileSync(resolve(dir, name), readFileSync(new URL('../../kernel/machine/' + name, import.meta.url)));
					for (const [file, digest] of Object.entries(assets))
						writeFileSync(resolve(dir, file), verified(resolve(diagnostics, file), digest));
					writeFileSync(resolve(dir, 'ST-PIN-LICENSE.txt'), readFileSync(new URL('../../kernel/families/ST-PIN-LICENSE.txt', import.meta.url)));
				}
				const c3 = resolve(base, '../c3-core');
				const uart = resolve(process.env.COSIM_UART_DIR || resolve(base, '../mqtt-thermal'));
				writeFileSync(resolve(dir, 'mqtt-at.bin'), verified(resolve(uart, 'at.bin'), '0648157f6208a8246842f3649cf6e1cf3d8aa86abbcf30b8343568156520bbd2'));
				writeFileSync(resolve(dir, 'mqtt-map.bin'), verified(resolve(uart, 'map.bin'), 'de0edf8e3d3eaaffb20d1c48cc73a04112ccdd9d9f732be7f75599f211b016d2'));
				writeFileSync(resolve(dir, 'mqtt-text.bin'), verified(resolve(uart, 'text.bin'), 'afd95e1e8596419f335f3c720da17d93dbe5e39b21d28b5c5ddb89dced1c540a'));
				writeFileSync(resolve(dir, 'thermal.bin'), verified(resolve(base, '../thermal-led/temperature-led-c3.bin'), 'ddea1d6b7f900463cd5049976aaa96253bf3e5c2df3baf07dcbb092bd3f1575d'));
				writeFileSync(resolve(dir, 'c3.wasm'), debugging ? verified(resolve(diagnostics, 'c3.wasm'), pins['c3.wasm']) : espWasm(c3, 'c3.wasm', '52da2e7249e2ec4819421f7d50e746d689b95651da955ae28a9f865dce0c43bd', 'b9a63e6eab7b624cbc595f9a9da7172b4714af01a2368c0a89a0b50eb46e6027'));
				writeFileSync(resolve(dir, 'c3.rom'), verified(resolve(c3, 'c3.rom'), '19ac22e08707df926fb0cf4c54795d4067b983fae8635f396ded173a6d78fc3c'));
				writeFileSync(resolve(dir, 's3.rom'), verified(resolve(base, '../c3-core/s3.rom'), 'c0ce0f338d1de1bdc6efbef1591779a2a42c1ab7d759d3c6ae8ae63a7dd34cfd'));
				writeFileSync(resolve(dir, 's3.wasm'), debugging ? verified(resolve(diagnostics, 's3.wasm'), pins['s3.wasm']) : espWasm(c3, 's3.wasm', '4f6f543d13be46de49640ebe38f9596381b5ef4a1e0af705944e4c718446c2e3', 'cbd1569c94151efb67f6110ffe2988f8655788cf2c657f83d32130657c0c4095'));
				const stm = resolve(base, '../stm32-f1/hal');
				writeFileSync(resolve(dir, 'stm32f103.wasm'), debugging ? verified(resolve(diagnostics, 'stm32f103.wasm'), pins['stm32f103.wasm']) : verified(resolve(stm, 'stm32f103.wasm'), '4128809519f1222b50fac80973dcbd79707e6080808d7ea0573168bc0dc93e69'));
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
						if (id === 'sensor') continue;
						// The three versions differ in behavior but preserve symbol layout.
						const symbols = verified(resolve(course, id + '.nm'), '8b64048163cd4ddba512dcaf645b3d08f8118fa9649a615609495f4955099089');
						if (id !== 'normal') continue;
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
				writeFileSync(resolve(dir, 'thermal-s3.bin'), verified(resolve(base, '../thermal-s3/temperature-led-s3.bin'), 'c5647373ca9de03b1f2b38400cbfbd5bea78d6ce36610f70267dd440cabd05e9'));
				writeFileSync(resolve(dir, 'C3-LICENSE'), verified(resolve(c3, 'build/LICENSE'), '9de2fd8155bb09da4f50be6e5eb0688bfbcc4808e9a94f7713145a321d52a396'));
				writeFileSync(resolve(dir, 'C3-NOTICE.txt'), 'Modified esp32sim https://github.com/mikroverk/esp32sim/tree/60e94fc398c7435fa393fff00d0f5fc1f31202f5 (MIT). C3 and S3 MMIO yielding, S3 dual-core scheduling, pin-level I2C0 and UART1 (8N1). ESP32-C3 rev3 and ESP32-S3 rev0 ROM ELFs from https://github.com/espressif/esp-rom-elfs (Espressif Systems, Apache 2.0, see ESP-EMU-LICENSE). Local testing only.');
				writeFileSync(resolve(dir, 'SIM-UPSTREAM.ts'), readFileSync(original));
				writeFileSync(resolve(dir, 'SIM-LOCAL.txt'), 'EDA-Cosim local integration. 2026-12-27. Modified startup, session routing and Wasm loading. Based on EasyEDA eext-simulation-with-simulide 21e770e7198a491dd9719a148c9c96e61ac1e776. For local testing only. Not an official distribution.');
			}
			if (kernel) {
				writeFileSync(resolve(dir, 'sim.wasm'), verified(resolve(kernel, 'sim.wasm'), '34f4572a8ad303b7867baa4125493afca9b227cba6038d5993ce31dcb82401f2'));
				writeFileSync(resolve(dir, 'SIM-LICENSE'), verified(resolve(kernel, 'SIM-LICENSE'), 'e9df4c4e4e64b8168a71c3c67668dcffabbe8fca11d4ac4a7d5482562cd1679c'));
				writeFileSync(resolve(dir, 'SIM-NOTICE.txt'), 'Private lab build. Includes unmodified SimulIDE Wasm (AGPL-3.0), EasyEDA & JLC Technology Group. Source: https://github.com/easyeda/eext-simulation-with-simulide/tree/21e770e7198a491dd9719a148c9c96e61ac1e776/simulide_to_wasm\n');
			}
			// The desktop host loads isolated files, so encode each window's
			// slot in its template just like the firmware inspector.
			for (const [source, name] of [['firmware', 'panel'], ['displays', 'display']]) {
				if (name === 'display' && !original) continue;
				const template = readFileSync(new URL(`../iframe/${source}.html`, import.meta.url), 'utf8');
				if (!template.includes('const slot=0;')) throw new Error(`缺少窗口编号模板 ${source}`);
				if (name === 'panel') {
					if (!template.includes('const logOnly=false;'))
						throw new Error('缺少独立日志模板');
					const log = template.replace('const logOnly=false;', 'const logOnly=true;');
					for (let slot = 0; slot < 16; slot++)
						writeFileSync(resolve(dir, `log-${slot}.html`), log.replace('const slot=0;', `const slot=${slot};`));
				}
				for (let slot = 1; slot < 16; slot++)
					writeFileSync(resolve(dir, `${name}-${slot}.html`), template.replace('const slot=0;', `const slot=${slot};`));
			}
			if (original) {
				for (const name of ['mqtt', 'com']) {
					const template = readFileSync(new URL(`../iframe/${name}.html`, import.meta.url), 'utf8');
					for (let slot = 0; slot < 16; slot++)
						writeFileSync(resolve(dir, `${name}-${slot}.html`), template.replace('const slot=0;', `const slot=${slot};`));
				}
			}
			writeFileSync(resolve(dir, 'cpu.wasm'), wasm);
			writeFileSync(resolve(dir, 'sht31.wasm'), verified(resolve(parts, 'sht31.wasm'), 'b1f4a6ef721268c8d3de248ee7cf4546917f603d8620a58cc40c6325656a4552'));
			writeFileSync(resolve(dir, 'sensor.bin'), original
				? verified(resolve(base, '../c3-core/demo/environment.bin'), 'f7a12f8df162086fede3b3702e00f25f6cfd3bde8961ed51bbe471bf67681209')
				: verified(resolve(parts, '_sensor_fw.bin'), '9a142df815c46926e6c3a5fbe09f053a5944d9f29e1c52829af83878b580887c'));
			writeFileSync(resolve(dir, 'leds.bin'), image);
			writeFileSync(resolve(dir, 'ESP-EMU-LICENSE'), license);
			writeFileSync(resolve(dir, 'NOTICE.txt'), 'Includes esp-emulator CPU, SHT31, protocol bindings and sensor demo firmware v1.2.0 (https://github.com/espressif/esp-emulator), Apache-2.0, and a local teaching image.\n');
		});
	},
};
