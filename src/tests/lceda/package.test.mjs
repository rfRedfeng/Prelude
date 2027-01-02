import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { decode, protocols } from '../../core/measurement/decode.mjs';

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

test('同一候选包使用独立扩展身份、菜单及启动入口', async (t) => {
	t.diagnostic(`SHA-256 ${sha256(bytes)}`);
	const manifest = JSON.parse(await resource('extension.json', 'string'));
	const { version } = JSON.parse(await source('extension/extension.json'));
	assert.equal(manifest.name, 'maplen-prelude');
	assert.equal(manifest.uuid, '2e5226685b954c85b44a0765bcf6c44b');
	assert.equal(manifest.version, version);
	assert.equal(manifest.displayName, 'Prelude');
	assert.equal(manifest.activationEvents.onStartupFinished, true);
	assert.equal(manifest.entry, './dist/index');
	await resource('dist/index.js');
	assert.deepEqual(Object.keys(manifest.headerMenus), ['sch']);
	const sim = manifest.headerMenus.sch[0].menuItems;
	await resource('iframe/clock.html');
	await resource('iframe/quick-probe.html');
	await resource('iframe/circuit-laws.html');
	const group = id => sim.find(item => item.id === id).menuItems;
	const actions = id => group(id).map(item => item.registerFn);
	assert.deepEqual(actions('preludeCircuitAnalysis'), ['showLaws', 'showVoltage', 'showCurrent', 'showPower', 'toggleVoltageLabels', 'toggleCurrentLabels', 'toggleCurrent']);
	assert.deepEqual(actions('preludePage'), ['checkSchematic', 'mapDevices', 'trace', 'placeSwitch']);
	assert.deepEqual(actions('preludeRun'), ['startPrelude', 'pausePrelude', 'resumePrelude', 'stopPrelude', 'step', 'stop']);
	for (const key of ['voltage', 'current', 'power'])
		assert.ok((await resource('dist/view-' + key + '.html', 'string')).includes(`const view='${key}';`));
	assert.deepEqual(sim.map(item => item.title), ['联算控制条', '原理图', '运行', '仪器', '电路分析', '测量与报告', '控制与调参', '示例', '帮助']);
	await resource('iframe/analysis.html');
	assert.deepEqual(actions('preludeAnalysis'), [
		'analysisSetup', 'analysisStatic', 'analysisTransient', 'analysisSweep', 'analysisPwm',
		'analysisBus', 'analysisReport', 'analysisOff',
	]);
	assert.deepEqual(actions('preludeControl'), ['analysisPlant', 'analysisPid', 'pidDevice']);
	assert.deepEqual(group('preludeExamples').map(item => item.title), ['智能温控灯', 'PWM 与虚拟仪器', 'LCD/OLED 双屏', '三总线与 OLED', 'MQTT 温控灯']);
	assert.deepEqual(group('preludeMeters').map(item => item.title), ['悬停快速测量', '示波器', '逻辑分析仪', '电压电流表']);
	const menu = Object.values(manifest.headerMenus).flat().flatMap(group => group.menuItems).flatMap(item => item.menuItems ?? item);
	for (const id of ['clock', 'toggleCurrent', 'placeSwitch', 'placeTemperatureLab', 'placeMqttLab', 'quickProbe', 'placeScope', 'placeLogic', 'multimeter', 'mapDevices', 'stop'])
		assert.ok(menu.some(item => item.registerFn === id), `缺少菜单 ${id}`);
	assert.equal(archive.file('dist/sim.wasm'), null);
	for (const name of ['README.md', 'CHANGELOG.md', 'NOTICE', 'dist/resources.json']) await resource(name);
});

test('F103 引擎和温控镜像符合当前构建的固定摘要，随附许可', async () => {
	const { resources } = JSON.parse(await source('examples/baseline/versions.json'));
	for (const manifest of ['debug-assets.json', 'families/assets.json', 'stm32/machine/assets.json']) {
		const assets = JSON.parse(await source('kernel/' + manifest));
		for (const [file, digest] of Object.entries(assets)) {
			const bytes = await resource('dist/' + file);
			assert.equal(sha256(bytes), digest, file);
			if (file.endsWith('.wasm')) assert.ok(WebAssembly.validate(bytes));
		}
	}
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
