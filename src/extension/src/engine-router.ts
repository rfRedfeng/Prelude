import { pairedFrame } from './native.ts';
import { topic } from './engine-profile.ts';
export { integrated, topic } from './engine-profile.ts';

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

// Only the desktop implementation verified on 4.1.128 dispatches these
// UI commands. Without the enabled provider the host opens an install dialog.
// Read its listener registration only. Never register or execute as that UUID.
export function nativePlaybackAvailable() {
	try {
		return eda.sys_Environment?.getEditorCurrentVersion?.(true) === '4.1.128'
			&& typeof eda.sys_Window?.openUI === 'function'
			&& eda.sch_Event.isEventListenerAlreadyExist('da6f02cde1cd4384abe56140588973b1.sim-engine-monitor');
	}
	catch { return false; }
}

type PlaybackEvent = 'SESSION_START' | 'SESSION_PAUSE' | 'SESSION_RESUME' | 'SESSION_STOP';
const uiAction = {
	SESSION_START: 'start_sim',
	SESSION_PAUSE: 'pause_sim',
	SESSION_RESUME: 'start_sim',
	SESSION_STOP: 'stop_sim',
} as const;

// The owner awaits an actual event from its own project and frame. Resolve
// outside the owner's serial queue, otherwise the command waits on itself.
export class NativePlayback {
	private pending?: { kind: PlaybackEvent; finish: (data?: Record<string, unknown>) => void };

	receive(kind: string, data: Record<string, unknown>) {
		const pending = this.pending;
		if (!pending || pending.kind !== kind) return false;
		pending.finish(data);
		return true;
	}

	async request(kind: PlaybackEvent, active: () => Promise<boolean>) {
		if (!await active() || this.pending) throw Error('仿真页已切换或原生控制尚未结束');
		const reply = await new Promise<Record<string, unknown> | undefined>((resolve) => {
			const finish = (data?: Record<string, unknown>) => {
				if (this.pending?.finish !== finish) return;
				this.pending = undefined;
				clearTimeout(timer);
				resolve(data);
			};
			const timer = setTimeout(() => finish(), 5000);
			this.pending = { kind, finish };
			try { void eda.sys_Window.openUI(uiAction[kind]).catch(() => finish()); }
			catch { finish(); }
		});
		if (!reply || !await active())
			throw Error('EDA 未确认原生播放操作，请检查图页、ERC 和顶部播放栏');
		return reply;
	}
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
		eda.sch_Event.addSimulationEnginePullEventListener('prelude-engine-events', 'all', (kind, data) => {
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
