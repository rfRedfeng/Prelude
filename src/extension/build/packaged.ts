// Prelude: adapt the SDK packaging entry to verify and package local simulation engines.
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';
import JSZip from 'jszip';

import extensionConfig from '../extension.json' with { type: 'json' };

import { fixUuid, packageExtension, testUuid } from './utils.ts';
import { getFormalVersion } from './version-utils.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * 主逻辑方法
 */
async function main() {
	if (!testUuid(extensionConfig.uuid)) {
		const newExtensionConfig = { ...extensionConfig };
		// @ts-expect-error - Removing default property from extension config
		delete newExtensionConfig.default;
		newExtensionConfig.uuid = fixUuid(extensionConfig.uuid);
		fs.writeJsonSync(path.join(__dirname, '../extension.json'), newExtensionConfig, { spaces: '\t', EOL: '\n', encoding: 'utf-8' });
	}

	const rootDir = path.join(__dirname, '../');
	const extensionName = extensionConfig.name ?? 'extension';
	const extensionVersion = getFormalVersion(rootDir);
	const fork = fs.existsSync(path.join(rootDir, 'dist/SIM-LOCAL.txt'));
	if (fork !== !!process.env.COSIM_SIMULIDE_ENTRY)
		throw new Error('构建类型改变，请先重新编译');
	if (fs.existsSync(path.join(rootDir, 'dist/stm32f429.wasm')) !== (process.env.COSIM_F429 === '1'))
		throw new Error('F429 构建选项改变，请先重新编译');
	const debugging = process.env.COSIM_DEBUG === '1';
	if (fork) {
		const wasm = fs.readFileSync(path.join(rootDir, 'dist/c3.wasm'));
		const hasDebug = WebAssembly.Module.exports(new WebAssembly.Module(Uint8Array.from(wasm))).some(e => e.name === 'debug_reg');
		if (hasDebug !== debugging) throw new Error('调试构建选项改变，请先重新编译');
	}
	const outputPath = path.join(__dirname, 'dist', debugging ? 'debug' : '', `${fork ? 'local-simulide-cosim' : extensionName}_v${extensionVersion}.eext`);
	fs.ensureDirSync(path.dirname(outputPath));

	const kernel = fs.existsSync(path.join(rootDir, 'dist/sim.wasm'));
	if (kernel && !fork) {
		const items = extensionConfig.headerMenus.simulationSchematicSimulIDE[0].menuItems;
		items.unshift({ id: 'cosimClock', title: '联算控制条', registerFn: 'clock' });
		items.find(i => i.registerFn === 'trace')!.title = '主控与联合仿真';
		items.find(i => i.registerFn === 'analyzer')!.title = '波形与逻辑分析仪';
		items.find(i => i.registerFn === 'step')!.title = '暂停后单步采样';
	}
	if (fork) {
		const { sch, simulationSchematicSimulIDE } = extensionConfig.headerMenus;
		sch[0].menuItems = sch[0].menuItems.filter(item => ['convertSheet', 'stageSheet'].includes(item.registerFn));
		// Use the same instrument devices as the lower library. Inspection and
		// sampling are actions on an instrument, not separate menu commands.
		Object.assign(simulationSchematicSimulIDE[0], { menuItems: [
			{ id: 'cosimExamples', title: '示例', menuItems: [
				{ id: 'cosimThermalLab', title: '智能温控灯', registerFn: 'placeTemperatureLab' },
				{ id: 'cosimMqttLab', title: 'MQTT 温控灯', registerFn: 'placeMqttLab' },
			] },
			{ id: 'cosimInstruments', title: '仪器', menuItems: [
				{ id: 'cosimScope', title: '示波器', registerFn: 'placeScope' },
				{ id: 'cosimLogic', title: '逻辑分析仪', registerFn: 'placeLogic' },
				{ id: 'cosimMeter', title: '电压电流表', registerFn: 'multimeter' },
			] },
			{ id: 'cosimSheet', title: '图页', menuItems: [
				{ id: 'mapDevices', title: '器件与引脚映射', registerFn: 'mapDevices' },
				{ id: 'nativestop', title: '解除图页绑定', registerFn: 'stop' },
			] },
		] });
	}
	if (fork) {
		// A local in-place upgrade, never an extension-store build. Require
		// an intact, separately retained rollback package for this version.
		const base = fs.readFileSync(process.env.COSIM_SIMULIDE_ROLLBACK || '');
		if (!kernel || createHash('sha256').update(base).digest('hex') !== 'a055b0605fbf93d23808a11c4f40ba8e7d6ae7e0218ac8a2dcbc4dcdf86080f2')
			throw new Error('需要原版 SimulIDE 1.10.1 安装包才能构建本地升级版');
		const zip = await JSZip.loadAsync(base, { checkCRC32: true });
		const installed = JSON.parse(await zip.file('extension.json')!.async('string'));
		Object.assign(extensionConfig, {
			uuid: installed.uuid,
			name: installed.name,
			displayName: `Prelude ${extensionVersion}${debugging ? ' · 调试开发版' : ''}`,
			description: '嘉立创 EDA 嵌入式软硬件协同仿真插件 · 基于 SimulIDE 1.10.1 修改的非官方版本。顶部按钮统一控制电气求解与固件。',
			activationEvents: { onStartupFinished: true },
			license: 'AGPL-3.0-or-later',
			repository: { type: 'local', url: '' },
		});
		for (const file of ['copyright.txt', 'LICENSE'])
			fs.writeFileSync(path.join(rootDir, 'dist', `UPSTREAM-${file}`), await zip.file(file)!.async('nodebuffer'));
	}
	await packageExtension(rootDir, outputPath, kernel ? JSON.stringify(extensionConfig) : undefined);
	console.log(`Packaging complete: ${outputPath}`);
}

main().catch((err) => {
	console.error('Packaging failed:', err);
	process.exitCode = 1;
});
