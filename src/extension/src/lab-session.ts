import type { Request } from './automation.ts';
import type { Command } from './controller.ts';
import type { NativePage } from './native.ts';
import { isAnalyzer } from './analyzer-device.ts';
import { status } from './automation.ts';
import { Controller, tag } from './controller.ts';
import { topic } from './engine-router.ts';
import { localFlash } from './firmware-bank.ts';
import { placeThermal } from './lab-experiment.ts';
import { labKey } from './lab-parts.ts';
import { openLabPage } from './native.ts';
import { reopenPair } from './paired-resume.ts';
import { isScope } from './scope-device.ts';

export const labTopic = 'eda-cosim-native-lab-command-v1';

// A startup context owns the direct page, even if a menu is run in a new
// context. The editor may deliver a selection and a command simultaneously.
export class LabSession {
	private owner?: Controller;
	private pending?: Promise<Controller>;
	private busy = false;

	get ready() {
		return !!this.owner && !this.owner.disposed;
	}

	private async attach(view: NativePage) {
		if (eda.sch_Event.isEventListenerAlreadyExist(tag))
			throw new Error('请先解除上一图页的仿真会话');
		const controller = new Controller();
		try {
			await controller.attachLab(view);
			this.owner = controller;
			return controller;
		}
		catch (e) {
			await controller.dispose();
			throw e;
		}
	}

	// START can be the first event after opening the project. Restore and
	// register the owner before publishing that first event on the bus.
	async ensureReady(direct: boolean) {
		if (!this.ready && eda.sch_Event.isEventListenerAlreadyExist(tag))
			return true;
		if (!this.ready && !localFlash())
			return !direct;
		const owner = await this.current(direct);
		return !!owner.native && !!owner.native.map.direct === direct;
	}

	async current(direct = true, fromOpenSource = false) {
		if (this.busy)
			throw new Error('正在放置教学电路，请稍候');
		if (this.pending)
			return this.pending;
		if (this.owner && !this.owner.disposed) {
			if (await this.owner.stillHere())
				return this.owner;
			await this.owner.dispose();
		}
		const storage = localFlash();
		if (!direct && !storage)
			throw new Error('请先从原图更新配对仿真页');
		this.pending = (direct ? openLabPage() : reopenPair(storage!, fromOpenSource)).then(view => this.attach(view));
		try {
			return await this.pending;
		}
		finally { this.pending = undefined; }
	}

	async place(project: string, frame: string, mqtt = false) {
		if (!project || !frame || this.busy || this.pending || eda.sch_Event.isEventListenerAlreadyExist(tag))
			throw new Error('请先解除旧会话并打开独立的空白仿真页');
		this.busy = true;
		try {
			return await this.attach(await placeThermal(project, frame, mqtt));
		}
		finally { this.busy = false; }
	}

	async rpc(q: Request) {
		if (q.method === 'place_thermal') {
			const owner = await this.place(q.params.project!, q.params.frame!);
			return owner.runCommand({ ...q, method: 'status' });
		}
		const page = await status();
		if (page.page !== 'lab')
			return;
		if (q.method !== 'status' && (!q.params.frame || q.params.frame !== page.frame))
			throw new Error('请指定当前课堂图的图框');
		const controller = await this.current();
		return controller.runCommand(q);
	}

	install() {
		// The editor can send more than one selection pair for the same click.
		let notice: { text: string; time: number } | undefined;
		const tell = (e: unknown) => {
			const text = e instanceof Error ? e.message : String(e);
			const time = Date.now();
			if (notice?.text === text && time - notice.time < 6000)
				return;
			notice = { text, time };
			eda.sys_Message.showToastMessage(text, undefined, 6);
		};
		// Closing the last simulation tab tears the editor down before
		// primitive queries are usable again. Retire its owner on CLOSE.
		eda.dmt_Event?.addEditorTabEventListener?.('cosim-lab-tab', 'close' as EDMT_EditorTabEventType, (_, tab) => {
			const session = this.owner;
			if (!session || session.disposed || !tab?.tabId || session.native?.map.target !== tab.tabId)
				return;
			return session.enqueue(() => session.dispose());
		});
		eda.sys_MessageBus.subscribe(labTopic, async (cmd: Command | { project: string; frame: string; mqtt?: boolean }) => {
			try {
				if (typeof cmd === 'object') {
					const controller = await this.place(cmd.project, cmd.frame, cmd.mqtt === true);
					await controller.monitor(controller.native!.board.mcu.uid);
					return;
				}
				if (eda.sch_Event.isEventListenerAlreadyExist(tag))
					return eda.sys_MessageBus.publish(topic, cmd);
				if ((await status()).page !== 'lab')
					return eda.sys_MessageBus.publish(topic, cmd);
				const controller = await this.current();
				await controller.enqueue(() => controller.execute(cmd));
			}
			catch (e) { tell(e); }
		});
		// Placing the component also selects it. Wait for a double click
		// before validating what may still be a half-wired circuit.
		let previous: { id: string; time: number } | undefined;
		eda.sch_Event.addMouseEventListener('cosim-lab-selection', 'selected' as ESCH_MouseEventType, async () => {
			if (this.busy || this.pending || eda.sch_Event.isEventListenerAlreadyExist(tag))
				return;
			const time = Date.now();
			const ids = await eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
			if (ids.length !== 1)
				return;
			const id = ids[0];
			const last = previous;
			previous = { id, time };
			// A single selection belongs to the editor (rotate, move, copy).
			// Only consume a matching second selection to open the inspector.
			if (last?.id !== id || time - last.time > 600)
				return;
			previous = undefined;
			try {
				let primitive = id;
				let item = await eda.sch_PrimitiveComponent.get(primitive);
				if (!item) {
					const attr = await eda.sch_PrimitiveAttribute.get(id);
					if (!attr || !['Designator', 'Value', 'Name'].includes(attr.getState_Key()))
						return;
					primitive = attr.getState_ParentPrimitiveId();
					item = await eda.sch_PrimitiveComponent.get(primitive);
				}
				if (!item || (!item.getState_OtherProperty()?.[labKey] && !isScope(item) && !isAnalyzer(item)))
					return;
				if ((await status()).page !== 'lab')
					return;
				const controller = await this.current();
				const part = controller.native?.partFor(primitive);
				if (part)
					await controller.monitor(part.uid);
				else {
					const device = controller.native?.instruments.find(item => item.body.id === primitive);
					if (device)
						await controller.monitor(device.uid);
				}
			}
			catch (e) { tell(e); }
		});
	}
}
