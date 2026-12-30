import original from 'simulide-original';
import { pairedFrame } from './native.ts';

export const integrated = !!original;
export const topic = 'esp-cosim-control-v51';

// The engine entry lives for the window. Menu callbacks can have a separate
// JS context. Decide only once at START, retaining the choice through STOP.
export function activateEngine(status?: string, hasLabSession?: (direct: boolean) => boolean | Promise<boolean>) {
	if (!original || status !== 'onStartupFinished')
		return;
	const stock = original;
	const id = 'cosim-local-simulide';
	if (eda.sch_Event.isEventListenerAlreadyExist(id))
		return;
	let owner: 'stock' | 'firmware' | undefined;
	let frame: string | undefined;
	let queue = Promise.resolve();
	eda.sch_Event.addSimulationEnginePullEventListener(id, 'all', (kind, data) => {
		if (!['SESSION_START', 'SESSION_PAUSE', 'SESSION_RESUME', 'SESSION_STOP', 'COMPONENT_UPDATE', 'SPEED_SET'].includes(kind))
			return;
		queue = queue.then(async () => {
			if (kind === 'SESSION_START') {
				if (owner === 'stock')
					await stock('SESSION_STOP', {});
				owner = undefined;
				frame = await pairedFrame(hasLabSession);
				owner = frame ? 'firmware' : 'stock';
			}
			if (owner === 'stock')
				await stock(kind, data);
			else if (owner === 'firmware')
				await eda.sys_MessageBus.publish(topic, { type: 'engine', kind, data, frame });
			if (kind === 'SESSION_STOP')
				owner = undefined;
		}).catch((error) => {
			eda.sys_Message.showToastMessage(`仿真事件未完成 · ${String(error)}`, undefined, 6);
		});
		return queue;
	});
	return true;
}
