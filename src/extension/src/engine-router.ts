import { pairedFrame } from './native.ts';
import { topic } from './engine-profile.ts';
export { compatibility, integrated, topic } from './engine-profile.ts';

const accepted = new Set(['SESSION_START', 'SESSION_PAUSE', 'SESSION_RESUME', 'SESSION_STOP', 'SESSION_STATE_QUERY', 'COMPONENT_UPDATE']);

// The SDK accepts state notifications, not commands to a second solver. Its
// return type is void. A synchronous echo must not enter our playback queue.
let publishing = false;
export function publishPlayback(state: 'RUNNING' | 'PAUSED' | 'STOPPED') {
	if (publishing || typeof eda.sch_SimulationEngine?.pushData !== 'function') return false;
	publishing = true;
	try {
		eda.sch_SimulationEngine.pushData('SESSION_STATE' as ESCH_DynamicSimulationEnginePushEventType, { state });
		return true;
	}
	catch { return false; }
	finally { publishing = false; }
}

function payload(kind: string, data: Record<string, unknown>) {
	if (kind === 'SESSION_START')
		return { netlist: data.netlist ?? data.fileContent ?? data.content ?? data.raw };
	if (kind !== 'COMPONENT_UPDATE') return {};
	const value = data.updateValueStr ?? data.value ?? data.val;
	return {
		updateCirID: data.updateCirID ?? data.id ?? data.componentId,
		attrInput: data.attrInput ?? data.attr ?? data.key,
		updateValueStr: value === 'true' ? true : value === 'false' ? false : value,
	};
}

export function activateEngine(status?: string, ready?: (direct: boolean) => boolean | Promise<boolean>) {
	if (status !== 'onStartupFinished' || eda.sch_Event.isEventListenerAlreadyExist('prelude-lab-selection'))
		return;
	// The host may block playback before SESSION_START (provider check/ERC).
	// The menu and MCU button still run the complete electrical simulation.
	if (typeof eda.sch_Event.addSimulationEnginePullEventListener !== 'function')
		return true;
	let page: { project: string; frame: string } | undefined;
	let queue = Promise.resolve();
	try {
		eda.sch_Event.addSimulationEnginePullEventListener('prelude-playback', 'all', (kind, data) => {
			if (publishing || !accepted.has(kind)) return;
			queue = queue.then(async () => {
				const start = kind === 'SESSION_START';
				if (start) page = undefined;
				let target = page;
				if (!target && kind !== 'COMPONENT_UPDATE') {
					// A panel can start the clock without a host START. Resolve the
					// current page without restoring or constructing a new session.
					const project = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid;
					if (!project) return;
					const frame = await pairedFrame(start ? ready : undefined);
					if (!frame || project !== (await eda.dmt_Project.getCurrentProjectInfo())?.uuid) return;
					target = { project, frame };
					if (start) page = target;
				}
				if (!target) return;
				if (kind === 'SESSION_STOP') page = undefined;
				await eda.sys_MessageBus.publish(topic, { type: 'engine', origin: 'eda', kind, data: payload(kind, data ?? {}), ...target });
			}).catch((error) => {
				eda.sys_Message.showToastMessage('Prelude 未能联动当前图页 · ' + (error instanceof Error ? error.message : String(error)));
			});
			return queue;
		});
	}
	catch {
		eda.sys_Message.showToastMessage('客户端未提供仿真事件，请在主控面板点「开始」联算');
	}
	return true;
}
