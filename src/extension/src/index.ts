// Prelude: extension entry for ordinary schematics and per-device controls.
import type { ExampleId } from './example-placement.ts';
import type { Command } from './controller.ts';
import './processor-packages.ts';
export { selfCheck, diagnose } from './diagnostics.ts';
import extensionConfig from '../extension.json' with { type: 'json' };
import { status as currentPage, installRemote, respond } from './automation.ts';
import { tag } from './controller.ts';
import { topic } from './engine-profile.ts';
import { labParts } from './lab-parts.ts';
import { LabSession, labTopic } from './lab-session.ts';
import { activateInstrumentLibrary, lab as instruments, logic, scope } from "./instrument-library.ts";
import { readPage } from "./sheet.ts";

const tell = (text: string) => eda.sys_Message.showToastMessage(text, undefined, 5);
const info = (text: string, title = 'Prelude') => eda.sys_Dialog.showInformationMessage(text, title);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
async function dispatch(command: Command) {
	return eda.sys_MessageBus.publish(labTopic, command);
}

export function activate(status?: string) {
	if (status !== 'onStartupFinished' || eda.sch_Event.isEventListenerAlreadyExist('prelude-lab-selection')) return;
	const lab = new LabSession();
	void activateInstrumentLibrary(status);
	lab.install();
	const idle = async () => ({ ...await currentPage(), running: false, hostActive: false, ready: false, state: 'idle', runId: null });
	installRemote(async q => {
		if (eda.sch_Event.isEventListenerAlreadyExist(tag)) {
			await eda.sys_MessageBus.publish(topic, { type: 'rpc', q });
			return;
		}
		await respond(q, () => lab.rpc(q));
	}, idle, q => lab.interrupt(q));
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
		const { parentProjectUuid: project, uuid: frame } = await readPage();
		return await eda.sys_MessageBus.publish(labTopic, { project, frame, mqtt, example });
	}
	catch (e) { info(errorText(e), '无法放置示例'); }
}

async function placeInstrument(spec: Pick<typeof scope, 'deviceId' | 'title'>) {
	try {
		const libraryUuid = await instruments.install();
		await readPage();
		// Pro resolves on cursor attachment. Only the editor may commit the
		// component, assign its designator and handle repeat placement / Esc.
		if (libraryUuid && await eda.sch_PrimitiveComponent.placeComponentWithMouse({ libraryUuid, uuid: spec.deviceId }))
			return;
		throw new Error('未找到器件');
	}
	catch (e) { tell(`${errorText(e)}，可从下方「库 → Prelude」选择${spec.title}`); }
}

export function placeScope() {
	return placeInstrument(scope);
}
export function placeLogic() {
	return placeInstrument(logic);
}

export function checkSchematic() {
	return eda.sys_MessageBus.publish(labTopic, 'checkSchematic');
}
export function mapDevices() {
	return dispatch('map');
}
export function toggleVoltageLabels() { return dispatch('toggleVoltageLabels'); }
export function toggleCurrentLabels() { return dispatch('toggleCurrentLabels'); }
export function toggleCurrent() { return dispatch('toggleCurrent'); }
export async function placeSwitch() {
	const sw = labParts.find(part => part.model === 'bzcn.tsa016');
	if (sw) return placeInstrument(sw);
}
export function multimeter() {
	return dispatch('meter');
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
export function inspectSchematic() { return dispatch('inspect'); }
export function startPrelude() { return dispatch('startPrelude'); }
export function pausePrelude() { return dispatch('pausePrelude'); }
export function resumePrelude() { return dispatch('resumePrelude'); }
export function stopPrelude() { return dispatch('stopPrelude'); }
export function showLaws() { return dispatch('laws'); }
export function showVoltage() { return dispatch('voltage'); }
export function showCurrent() { return dispatch('current'); }
export function showPower() { return dispatch('power'); }
export function quickProbe() { return dispatch('quickProbe'); }
export function analysisSetup() { return dispatch('analysisSetup'); }
export function analysisStatic() { return dispatch('analysisStatic'); }
export function analysisTransient() { return dispatch('analysisTransient'); }
export function analysisSweep() { return dispatch('analysisSweep'); }
export function analysisPwm() { return dispatch('analysisPwm'); }
export function analysisPid() { return dispatch('analysisPid'); }
// A physical device has its own connection lifetime, independent of a sheet or simulator.
export async function pidDevice() {
	try {
		const frames = eda.sys_IFrame, id = 'preludePidDevice';
		if (await frames.isIFrameAlreadyExist(id) && await frames.showIFrame(id)) return;
		const { width, height } = eda.sys_Window.getViewportSize();
		if (!await frames.openIFrame('/iframe/pid-device.html', Math.min(width-24,860), Math.min(height-100,640), id, {
			title:'Prelude · PID 串口调参',grayscaleMask:false,maximizeButton:true,minimizeButton:true,minimizeStyle:'collapsed',
		})) throw Error('请核对扩展资源');
	}
	catch (e) { tell('无法打开 PID 串口调参窗口。' + errorText(e)); }
}
export function analysisPlant() { return dispatch('analysisPlant'); }
export function analysisBus() { return dispatch('analysisBus'); }
export function analysisReport() { return dispatch('analysisReport'); }
export function analysisOff() { return dispatch('analysisOff'); }
export function about() {
	return info('普通原理图联合仿真\n教程 ' + extensionConfig.homepage, 'Prelude v' + extensionConfig.version);
}
