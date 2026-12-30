import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { decode, protocols } from '../../core/measurement/decode.mjs';

// Different experimental builds share a version. Never infer the candidate from its name.
const debugBuild = process.env.COSIM_DEBUG === '1';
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
	assert.equal(manifest.displayName, `Prelude ${version}${debugBuild ? ' · 调试开发版' : ''}`);
	assert.equal(manifest.activationEvents.onStartupFinished, true);
	assert.equal(manifest.entry, './dist/index');
	await resource('dist/index.js');
	const sim = manifest.headerMenus.simulationSchematicSimulIDE[0].menuItems;
	assert.deepEqual(sim.map(item => item.title), ['示例', '仪器', '图页']);
	assert.deepEqual(sim[0].menuItems.map(item => item.title), ['智能温控灯', 'MQTT 温控灯']);
	assert.deepEqual(sim[1].menuItems.map(item => item.title), ['示波器', '逻辑分析仪', '电压电流表']);
	const menu = Object.values(manifest.headerMenus).flat().flatMap(group => group.menuItems).flatMap(item => item.menuItems ?? item);
	for (const id of ['convertSheet', 'placeTemperatureLab', 'placeMqttLab', 'placeScope', 'placeLogic', 'multimeter', 'mapDevices', 'stop'])
		assert.ok(menu.some(item => item.registerFn === id), `缺少菜单 ${id}`);
	for (const name of ['UPSTREAM-LICENSE', 'UPSTREAM-copyright.txt']) await resource(`dist/${name}`);
});

test('F103 引擎和温控镜像符合当前构建的固定摘要，随附许可', async () => {
	const { resources } = JSON.parse(await source('examples/baseline/versions.json'));
	const wasm = await resource('dist/stm32f103.wasm');
	if (debugBuild) {
		const debug = { ...JSON.parse(await source('kernel/debug-assets.json')), ...JSON.parse(await source('kernel/families/assets.json')) };
		for (const [file, digest] of Object.entries(debug)) {
			const bytes = await resource('dist/' + file);
			assert.equal(sha256(bytes), digest);
			if (file.endsWith('.wasm')) assert.ok(WebAssembly.validate(bytes));
		}
	}
	else assert.equal(sha256(wasm), resources['hal/stm32f103.wasm']);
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

test('分析仪内联共享协议组件及注册表，包内解码与共享模块一致', async () => {
	for (const type of ['analyzer', 'scope']) {
		for (const index of [0, 1, 15]) {
			const panel = await windowHtml(`dist/${type}-${index}.html`);
			assert.ok(panel.includes(`const slot=${index};`));
			assert.ok(!panel.includes('connectClips'));
		}
	}
	const html = await windowHtml('dist/analyzer-0.html');
	const scripts = [...html.matchAll(/<script id="decoders">([\s\S]*?)<\/script>/g)];
	assert.equal(scripts.length, 1);
	const bundled = compileFunction(scripts[0][1] + '\nreturn { decode, protocols };')();
	assert.deepEqual(bundled.protocols.map(p => [p.id, p.label, p.channels]), protocols.map(p => [p.id, p.label, p.channels]));
	const rows = [[0, 3.3]];
	let us = 100;
	function pulse(volts, duration) {
		rows.push([us * 1e6, volts]);
		us += duration;
	}
	pulse(0, 20000);
	pulse(3.3, 30);
	pulse(0, 80);
	pulse(3.3, 80);
	for (const byte of [0x37, 0, 0x19, 0, 0x50]) {
		for (let bit = 7; bit >= 0; bit--) {
			pulse(0, 50);
			pulse(3.3, byte & (1 << bit) ? 70 : 27);
		}
	}
	pulse(0, 50);
	pulse(3.3, 50);
	const opts = { protocol: 'dht11', x: 1, threshold: 1.65 };
	assert.deepEqual(bundled.decode(rows, us * 1e6, opts), decode(rows, us * 1e6, opts));
	assert.equal(bundled.decode(rows, us * 1e6, opts)[0].data, '37 00 19 00 50');
	assert.doesNotMatch(html.replace(scripts[0][0], ''), /decode\.mjs/);
	assert.match(html.replace(scripts[0][0], ''), /\bdecode\(wave\.rows,/);
});
