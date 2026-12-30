import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import test from 'node:test';
import { decode } from '../../core/measurement/decode.mjs';

// Different experimental builds share a version. Never infer the candidate from its name.
const candidate = process.env.COSIM_EEXT;
assert.ok(candidate && isAbsolute(candidate), '请用 COSIM_EEXT 指定本次候选 .eext 包的绝对路径');
const JSZip = createRequire(new URL('../../extension/package.json', import.meta.url))('jszip');
const bytes = await readFile(candidate);
const archive = await JSZip.loadAsync(bytes, { checkCRC32: true });
const sha256 = data => createHash('sha256').update(data).digest('hex');
const source = path => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const sizing = await source('extension/iframe/sizing.js');

async function resource(path, type = 'nodebuffer') {
	const file = archive.file(path);
	assert.ok(file, `候选包缺少 ${path}`);
	const data = await file.async(type);
	assert.ok(data.length, `${path} 为空`);
	return data;
}

async function windowHtml(path) {
	const html = await resource(path, 'string');
	assert.ok(html.includes(`<script>${sizing}</script>`), `${path} 未内联当前窗口缩放脚本`);
	assert.doesNotMatch(html, /\bsrc\s*=\s*["'][^"']*sizing\.js/i, path);
	return html;
}

test('同一候选包使用集成扩展身份、菜单及启动入口', async (t) => {
	t.diagnostic(`SHA-256 ${sha256(bytes)}`);
	const manifest = JSON.parse(await resource('extension.json', 'string'));
	const { version } = JSON.parse(await source('extension/extension.json'));
	assert.equal(manifest.name, 'simulation-with-simulide');
	assert.equal(manifest.uuid, 'da6f02cde1cd4384abe56140588973b1');
	assert.equal(manifest.version, version);
	assert.equal(manifest.displayName, `Prelude ${version}`);
	assert.equal(manifest.activationEvents.onStartupFinished, true);
	assert.equal(manifest.entry, './dist/index');
	await resource('dist/index.js');
	const menu = Object.values(manifest.headerMenus).flat().flatMap(group => group.menuItems);
	for (const id of ['convertSheet', 'placeTemperatureLab', 'placeMqttLab', 'placeAnalyzer', 'analyzer'])
		assert.ok(menu.some(item => item.registerFn === id), `缺少菜单 ${id}`);
	for (const name of ['UPSTREAM-LICENSE', 'UPSTREAM-copyright.txt']) await resource(`dist/${name}`);
});

test('F103 引擎和温控镜像与 K01 固定输入一致，随附许可', async () => {
	const { resources } = JSON.parse(await source('examples/baseline/versions.json'));
	const wasm = await resource('dist/stm32f103.wasm');
	assert.equal(sha256(wasm), resources['hal/stm32f103.wasm']);
	assert.ok(WebAssembly.validate(wasm));
	assert.equal(sha256(await resource('dist/thermal-stm32f103.bin')), resources['hal/hal.bin']);
	for (const name of ['STM32', 'STM32-DEVICE', 'STM32-HAL', 'ARM-CMSIS'])
		await resource(`dist/${name}-LICENSE`);
});

test('串口和 MQTT 各 16 个独立窗口均内联脚本，含三种通信示例固件', async () => {
	for (const mode of ['at', 'map', 'text']) await resource(`dist/mqtt-${mode}.bin`);
	for (const name of ['com', 'mqtt']) {
		for (let slot = 0; slot < 16; slot++) {
			const path = `dist/${name}-${slot}.html`;
			const html = await windowHtml(path);
			assert.deepEqual([...html.matchAll(/\bconst slot=(\d+);/g)].map(m => Number(m[1])), [slot], path);
			if (name === 'mqtt') {
				assert.match(html, /通用 MQTT/u, path);
				assert.doesNotMatch(html, /name="provider"|产品密钥|离线下行/u, path);
			}
		}
	}
});

test('分析仪只内联一份共享解码函数且采集页面调用它', async () => {
	const html = await windowHtml('iframe/analyzer.html');
	const scripts = [...html.matchAll(/<script id="decoders">([\s\S]*?)<\/script>/g)];
	assert.equal(scripts.length, 1);
	assert.equal(sha256(scripts[0][1].trim()), sha256(decode.toString().trim()));
	assert.doesNotMatch(html, /decode\.mjs/);
	assert.match(html.replace(scripts[0][0], ''), /\bdecode\(wave\.rows,/);
});
