import type { Request } from './automation.ts';
import type { Command } from './controller.ts';
import type { NativePage } from './native.ts';
import { isAnalyzer } from './analyzer-device.ts';
import { status } from './automation.ts';
import { Controller, tag } from './controller.ts';
import { topic } from './engine-profile.ts';
import { localFlash } from './firmware-bank.ts';
import type { ExampleId } from './example-placement.ts';
import { bundledActions } from './firmware-examples.ts';
import { placeExample, placeThermal } from './lab-experiment.ts';
import { labKey } from './lab-parts.ts';
import { openLabPage } from './native.ts';
import { reopenPair } from './paired-resume.ts';
import { showPinGuide } from './pin-guide.ts';
import { isScope } from './scope-device.ts';

export const labTopic = 'prelude-lab-command-v1';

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
		// A direct page can restore its bundled image from the extension
		// configuration even if the host does not expose a filesystem.
		if (!this.ready && !direct && !localFlash()) return true;
		const owner = await this.current(direct);
		return !!owner.native && !!owner.native.map.direct === direct;
	}

	async current(direct = true, fromOpenSource = false) {
		if (this.busy)
			throw new Error('正在放置示例电路，请稍候');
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

	async place(project: string, frame: string, mqtt = false, example?: ExampleId) {
		if (!project || !frame || this.busy || this.pending || eda.sch_Event.isEventListenerAlreadyExist(tag))
			throw new Error('请先解除旧会话并打开独立的空白仿真页');
		this.busy = true;
		try {
			const view = example ? await placeExample(project, frame, example) : await placeThermal(project, frame, mqtt);
			return await this.attach(view);
		}
		finally { this.busy = false; }
	}

	async rpc(q: Request) {
		if (q.method === 'place_thermal') {
			const owner = await this.place(q.params.project!, q.params.frame!);
			return owner.runCommand({ ...q, method: 'status' });
		}
		const page = await status();
		if (page.page !== 'lab' && page.page !== 'paired')
			return;
		if (q.method !== 'status' && (!q.params.frame || q.params.frame !== page.frame))
			throw new Error('请指定当前示例图的图框');
		const controller = await this.current(page.page === 'lab', true);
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
		eda.dmt_Event?.addEditorTabEventListener?.('prelude-lab-tab', 'close' as EDMT_EditorTabEventType, (_, tab) => {
			const session = this.owner;
			if (!session || session.disposed || !tab?.tabId || session.native?.map.target !== tab.tabId)
				return;
			return session.enqueue(() => session.dispose());
		});
		eda.sys_MessageBus.subscribe(labTopic, async (cmd: Command | { project: string; frame: string; mqtt?: boolean; example?: ExampleId }) => {
			try {
				if (typeof cmd === 'object') {
					if (cmd.example !== undefined && !['pwm', 'displays', 'buses'].includes(cmd.example))
						throw Error('未知示例');
					const controller = await this.place(cmd.project, cmd.frame, cmd.mqtt === true, cmd.example);
					const uid = controller.native!.board.mcu.uid;
					await controller.enqueue(async () => {
						await controller.monitor(uid);
						await controller.load(cmd.mqtt ? 'mqttDemo' : bundledActions[cmd.example ?? 'thermal'], uid);
					});
					return;
				}
				if (eda.sch_Event.isEventListenerAlreadyExist(tag))
					return eda.sys_MessageBus.publish(topic, cmd);
				const page = await status();
				if (page.page !== 'lab' && page.page !== 'paired')
					throw Error('请先打开含 Prelude 主控的仿真图页，或从原图执行转换');
				const controller = await this.current(page.page === 'lab', true);
				await controller.enqueue(() => controller.execute(cmd));
			}
			catch (e) { tell(e); }
		});
		// Placing the component also selects it. Wait for a double click
		// before validating what may still be a half-wired circuit.
		let previous: { id: string; time: number } | undefined;
		eda.sch_Event.addMouseEventListener('prelude-lab-selection', 'selected' as ESCH_MouseEventType, async () => {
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
				if (!item) return;
				const page = await status();
				if (page.page === 'unpaired' && page.frame) {
					await showPinGuide(primitive);
					return;
				}
				const direct = page.page === 'lab';
				if (page.page !== 'paired' && (!direct || (!item.getState_OtherProperty()?.[labKey] && !isScope(item) && !isAnalyzer(item))))
					return;
				let controller: Controller;
				try {
					controller = await this.current(direct, true);
				}
				catch (error) {
					// A half-wired drawing cannot own a simulation. Inspect just
					// this symbol, leaving the next start/preflight to validate it.
					if (direct) {
						const now = await status();
						if (page.project !== now.project || page.frame !== now.frame || await showPinGuide(primitive))
							return;
					}
					throw error;
				}
				const view = controller.native;
				const uid = view?.partFor(primitive)?.uid ?? view?.instruments.find(item => item.body.id === primitive)?.uid;
				if (uid && await view?.active())
					await controller.inspectSelected(uid);
			}
			catch (e) { tell(e); }
		});
	}
}
