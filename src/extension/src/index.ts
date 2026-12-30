import type { Command } from './controller.ts';
import './processor-packages.ts';
import loadKernel from 'simulide-kernel';
import extensionConfig from '../extension.json' with { type: 'json' };
import { authorizedSource, status as currentPage, installRemote, respond } from './automation.ts';
import { Controller, tag } from './controller.ts';
import { activateEngine, integrated, topic } from './engine-router.ts';
import { activateInstrumentLibrary } from './instrument-library.ts';
import { LabSession, labTopic } from './lab-session.ts';
import { directContext } from './native.ts';
import { readPage } from './sheet.ts';

const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const info = (text: string, title = '嵌入式仿真') => eda.sys_Dialog.showInformationMessage(text, title);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
async function dispatch(command: Command) {
	try {
		if (eda.sch_Event.isEventListenerAlreadyExist(tag))
			return eda.sys_MessageBus.publish(topic, command);
		// 4.1.128 menu callbacks can have a different listener registry from
		// the source page. The extension's private message bus spans both.
		if (command !== 'transfer' && command !== 'stage') {
			const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
			if (doc?.documentType === 1)
				return tell('请从源图执行更新/转换到仿真');
			return eda.sys_MessageBus.publish(integrated ? labTopic : topic, command);
		}
		const page = await readPage();
		const owner = new Controller(page);
		await owner.enqueue(() => owner.execute(command));
		owner.schedule();
	}
	catch (e) { info(errorText(e), '无法打开仿真'); }
}

export function activate(status?: string) {
	const lab = new LabSession();
	if (!activateEngine(status, () => lab.ready))
		return;
	void activateInstrumentLibrary(status);
	lab.install();
	let owner: Controller | undefined;
	installRemote(async (q) => {
		if (owner && !owner.disposed)
			return owner.request(q);
		if (eda.sch_Event.isEventListenerAlreadyExist(tag)) {
			await eda.sys_MessageBus.publish(topic, { type: 'rpc', q });
			return;
		}
		await respond(q, async () => {
			if (q.method !== 'convert') {
				const response = await lab.rpc(q);
				if (response)
					return response;
			}
			if (q.method === 'status')
				return { ...await currentPage(), running: false, hostActive: false, ready: false };
			if (q.method !== 'convert')
				throw new Error('请先在原图调用 cosim_convert');
			const page = await authorizedSource(q);
			const instance = new Controller(page);
			owner = instance;
			try {
				const result = await instance.runCommand(q);
				instance.schedule();
				return result;
			}
			catch (e) {
				await instance.dispose();
				throw e;
			}
		});
	});
}
export function placeTemperatureLab() {
	return placeLab(false);
}
export function placeMqttLab() {
	return placeLab(true);
}
async function placeLab(mqtt: boolean) {
	try {
		const { project, frame, items } = await directContext();
		if (items.length)
			return tell('请新建一张空白 SimulIDE 页，不覆盖已有内容');
		return eda.sys_Dialog.showConfirmationMessage(
			mqtt
				? '放置温控灯和 UART-MQTT 并接好 IO4 和 IO3。在线工程会同步图纸。双击 MQ1 配置已有服务器，给主控选择「MQTT · AT」，再按顶部开始。'
				: '放置 ESP32-C3、SHT31、LED、电阻、电源与导线。在线工程会同步图纸。完成后请导入固件并按顶部开始。',
			mqtt ? '在空白仿真页搭建串口 MQTT 温控灯' : '在空白仿真页搭建温控灯',
			'放置',
			'取消',
			ok => ok && eda.sys_MessageBus.publish(labTopic, { project, frame, mqtt }),
		);
	}
	catch (e) { info(errorText(e), '无法放置温控灯'); }
}

export function mapDevices() {
	return dispatch('map');
}
export function stageSheet() {
	return eda.sys_Dialog.showConfirmationMessage(
		'在独立仿真页保留原图器件和接线，逐个选择模型、映射引脚。请先在本工程准备一张空白 SimulIDE 页。在线工程会同步副本。',
		'转换并绑定器件',
		'转换',
		'取消',
		ok => ok && dispatch('stage'),
	);
}
export function convertSheet() {
	return eda.sys_Dialog.showConfirmationMessage(
		'优先更新已配对仿真页。首次转换请在本工程新建一张空白 SimulIDE 页，再回到原图转换。遇到未知器件会先保留图形和接线，等待选择模型。在线工程会同步仿真副本，原图只读。',
		'转换到独立仿真图页',
		'转换',
		'取消',
		(ok) => {
			if (ok)
				return dispatch('transfer');
		},
	);
}
export function runLocal() {
	return dispatch('local');
}
export function runDemo() {
	return dispatch('demo');
}
export function placeAnalyzer() {
	return dispatch('placeAnalyzer');
}
export function oscilloscope() {
	return dispatch('scope');
}
export function multimeter() {
	return dispatch('meter');
}
export function analyzer() {
	return dispatch('analyzer');
}
export function clock() {
	return dispatch('clock');
}
export function step() {
	return dispatch('step');
}
export function trace() {
	return dispatch('trace');
}
export function stop() {
	return dispatch('stop');
}
export function openPanel() {
	return eda.sys_IFrame.openIFrame('/iframe/index.html', 1180, 780, 'esp-cosim-panel');
}
export function about() {
	info(integrated ? '绑定固件后，直接使用顶部开始、暂停、继续和停止，同步控制电路与固件。' : loadKernel ? '联算控制条显示固件与电路共用的时钟。图上灯效需先在顶部启动并暂停，再点控制条「开始联算」。' : 'ESP32-C3 与 SHT31 · 直流近似 · 载入固件后，用顶部开始、暂停和继续同步控制固件。', `Prelude v${extensionConfig.version}`);
}
