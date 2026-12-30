// Prelude: extension entry for EDA simulation pages and per-device controls.
import type { ExampleId } from './example-placement.ts';
import type { Command } from './controller.ts';
import './processor-packages.ts';
export { selfCheck, diagnose } from './diagnostics.ts';
import extensionConfig from '../extension.json' with { type: 'json' };
import { authorizedSource, status as currentPage, installRemote, respond } from './automation.ts';
import { Controller, tag } from './controller.ts';
import { activateEngine, integrated, topic } from './engine-router.ts';
import { activateInstrumentLibrary, lab as instruments, logic, scope } from './instrument-library.ts';
import { LabSession, labTopic } from './lab-session.ts';
import { directContext } from './native.ts';
import { readPage } from './sheet.ts';

const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const info = (text: string, title = 'Prelude') => eda.sys_Dialog.showInformationMessage(text, title);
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
	if (!activateEngine(status, direct => lab.ensureReady(direct)))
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
				return { ...await currentPage(), running: false, hostActive: false, ready: false, state: 'idle', runId: null };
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
	}, async () => ({ ...await currentPage(), running: false, hostActive: false, ready: false, state: 'idle', runId: null }));
}
export function placeTemperatureLab() {
	return placeLab(false);
}
export function placeMqttLab() {
	return placeLab(true);
}
export function placePwmLab() { return placeLab(false, 'pwm'); }
export function placeDisplayLab() { return placeLab(false, 'displays'); }
export function placeBusLab() { return placeLab(false, 'buses'); }
async function placeLab(mqtt: boolean, example?: ExampleId) {
	try {
		const { project, frame, items } = await directContext();
		if (items.length)
			return tell('请新建一张空白 SimulIDE 页，不覆盖已有内容');
		return await eda.sys_MessageBus.publish(labTopic, { project, frame, mqtt, example });
	}
	catch (e) { info(errorText(e), '无法放置示例'); }
}

async function placeInstrument(spec: typeof scope) {
	try {
		const libraryUuid = await instruments.install();
		await directContext();
		// Pro resolves on cursor attachment. Only the editor may commit the
		// component, assign its designator and handle repeat placement / Esc.
		if (libraryUuid && await eda.sch_PrimitiveComponent.placeComponentWithMouse({ libraryUuid, uuid: spec.deviceId }))
			return;
		throw new Error('未找到仪器');
	}
	catch (e) { tell(`${errorText(e)}，可从下方「库 → Prelude → 仪器仪表」选择${spec.title}`); }
}

export function placeScope() {
	return placeInstrument(scope);
}
export function placeLogic() {
	return placeInstrument(logic);
}

export function mapDevices() {
	return dispatch('map');
}
export function stageSheet() {
	return eda.sys_Dialog.showConfirmationMessage(
		'在当前原理图核对器件模型和引脚，应用后再转换到独立仿真页。请先在本工程准备一张空白 SimulIDE 页。在线工程会同步副本。',
		'转换并绑定器件',
		'转换',
		'取消',
		ok => ok && dispatch('stage'),
	);
}
export function convertSheet() {
	return eda.sys_Dialog.showConfirmationMessage(
		'优先更新已配对仿真页。首次转换请在本工程新建一张空白 SimulIDE 页，再回到原图转换。已匹配的器件自动绑定。未知器件先在原理图核对模型和引脚，应用后再生成仿真图。在线工程会同步仿真副本，原图只读。',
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
	if (!integrated)
		return dispatch('local');
}
export function runDemo() {
	if (!integrated)
		return dispatch('demo');
}
export function multimeter() {
	return dispatch('meter');
}
export function analyzer() {
	if (!integrated)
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
	return eda.sys_IFrame.openIFrame('/iframe/index.html', 1180, 780, 'prelude-panel');
}
export function startPrelude() { return dispatch('startPrelude'); }
export function pausePrelude() { return dispatch('pausePrelude'); }
export function resumePrelude() { return dispatch('resumePrelude'); }
export function stopPrelude() { return dispatch('stopPrelude'); }
export function about() {
	return info('双击主控选择固件，用「Prelude → 运行」开始、暂停或停止。双击器件查看日志、屏幕或仪器。\n教程 ' + extensionConfig.homepage, 'Prelude v' + extensionConfig.version);
}
