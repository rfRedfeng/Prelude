import type { Request } from './automation.ts';
import type { Image } from './firmware.ts';
import type { Command } from './controller.ts';
import type { SchematicPage } from './schematic-page.ts';
import { PROTOCOL_VERSION, status } from './automation.ts';
import { BindingPanel } from './binding-panel.ts';
import { readPage } from './sheet.ts';
import { buildSourceSimulation, readSourceSimulation, sourceActive } from './source-simulation.ts';
import { Controller, tag } from './controller.ts';
import { topic } from './engine-profile.ts';
import { toggleLabels } from './wire-labels.ts';
import { toggleCurrent } from './current-markers.ts';
import type { ExampleId } from './example-placement.ts';
import { bundledActions } from './firmware-examples.ts';
import { applySheetEdit, placeExample, placeThermal, previewSheetEdit } from './lab-experiment.ts';
import { openSourceSimulation } from './schematic-page.ts';
import { checkSchematic } from './schematic-check.ts';
import { showPinGuide } from './pin-guide.ts';

export const labTopic = 'prelude-lab-command-v1';

// A startup context owns the direct page, even if a menu is run in a new
// context. The editor may deliver a selection and a command simultaneously.
export class LabSession {
	private owner?: Controller;
	// Keep only volatile firmware for open tabs, never an inactive solver or MCU.
	private readonly tabImages = new Map<string, Map<string, Image>>();
	private pending?: Promise<Controller>;
	private busy = false;

	get ready() {
		return !!this.owner && !this.owner.disposed;
	}

	interrupt(q: Request) {
		this.owner?.interrupt(q);
	}

	private async attach(view: SchematicPage) {
		if (eda.sch_Event.isEventListenerAlreadyExist(tag))
			throw new Error('请先解除上一图页的仿真会话');
		const tab = view.map.target;
		const images = this.tabImages.get(tab) ?? new Map<string, Image>();
		this.tabImages.set(tab, images);
		const controller = new Controller(() => {
			if (this.owner === controller) this.owner = undefined;
			if (!images.size && this.tabImages.get(tab) === images) this.tabImages.delete(tab);
		}, images);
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

	async current() {
		if (this.busy) throw Error('正在放置示例电路，请稍候');
		this.pending ??= this.resolveCurrent().finally(() => { this.pending = undefined; });
		const owner = await this.pending;
		if (!await owner.stillHere()) throw Error('已切换原理图');
		return owner;
	}

	private async resolveCurrent() {
		const stale = this.owner;
		if (stale && !stale.disposed) {
			if (await stale.stillHere() && !stale.disposed) return stale;
			await stale.enqueue(() => stale.dispose('leave-tab'));
		}
		return this.attach(await openSourceSimulation(await readPage()));
	}

	async place(project: string, frame: string, mqtt = false, example?: ExampleId) {
		if (!project || !frame || this.busy || this.pending || eda.sch_Event.isEventListenerAlreadyExist(tag))
			throw new Error('请先解除旧会话并打开空白普通原理图');
		this.busy = true;
		try {
			const view = example ? await placeExample(project, frame, example) : await placeThermal(project, frame, mqtt);
			return await this.attach(view);
		}
		finally { this.busy = false; }
	}

	private async sourceMapping() {
		const page = await readPage();
		const { raw, scope, confirmed, sheetVersion } = await readSourceSimulation(page);
		await this.mapping?.close();
		const active = async () => await sourceActive(page)
			&& (await readSourceSimulation(page)).sheetVersion === sheetVersion;
		return this.mapping = new BindingPanel(raw, scope, async () => {
			if (!await active()) throw Error('原理图已切换');
			await buildSourceSimulation(page);
		}, active, confirmed, true);
	}

	private mapping?: BindingPanel;

	async rpc(q: Request) {
		if (q.method === 'place_thermal') {
			const owner = await this.place(q.params.project!, q.params.frame!);
			return owner.runCommand({ ...q, method: 'status' });
		}
		const page = await status();
		if (page.page === 'schematic') {
			if (q.method !== 'status' && (q.params.frame !== page.frame || (q.params.project && q.params.project !== page.project)))
				throw Error('请指定当前普通原理图');
			if (!this.ready && (q.method === 'sheet_preview' || q.method === 'sheet_apply')) {
				if (!Array.isArray(q.params.ops)) throw Error('缺少图纸修改清单');
				if (this.busy || this.pending) throw Error('正在核对原理图');
				this.busy = true;
				try {
					return q.method === 'sheet_preview' ? await previewSheetEdit(page.project!, page.frame!, q.params.ops)
						: await applySheetEdit(page.project!, page.frame!, q.params.sheetVersion!, q.params.ops);
				}
				finally { this.busy = false; }
			}
			if (!this.ready && q.method === 'bindings') {
				const data = await readSourceSimulation(await readPage());
				return { ...data.state, sheetVersion: data.sheetVersion };
			}
			if (!this.ready && q.method === 'apply') {
				const panel = await this.sourceMapping();
				await panel.commit(q.params.bindings!, q.params.remember);
				return (await this.current()).runCommand({ ...q, method: 'status' });
			}
			try {
				const controller = await this.current();
				return controller.runCommand(q);
			}
			catch (error) {
				if (q.method === 'status') {
					// Even an incomplete drawing can be inspected and mapped. A valid
					// drawing reports its controllers and restored image on first query.
					return { ...page, protocolVersion: PROTOCOL_VERSION, ready: false, running: false, hostActive: false, state: 'idle', runId: null,
						capabilities: { protocolVersion: PROTOCOL_VERSION, unifiedRuntime: true, schematicRun: true, preflight: true, pageDebug: true, sheetEdit: true } };
				}
				if (q.method !== 'preflight') throw error;
				return { frame: page.frame, ok: false, nativeErc: 'not-run', issues: [{ code: 'schematic', message: String(error) }] };
			}
		}
		if (q.method === 'status')
			return { ...page, protocolVersion: PROTOCOL_VERSION, ready: false, running: false, hostActive: false, state: 'idle', runId: null };
		throw Error('请先打开普通原理图');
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
		// Closing the last schematic tab tears the editor down before
		// primitive queries are usable again. Retire its owner on CLOSE.
		eda.dmt_Event?.addEditorTabEventListener?.('prelude-lab-tab', 'close' as EDMT_EditorTabEventType, (_, tab) => {
			if (!tab?.tabId) return;
			this.tabImages.delete(tab.tabId);
			const session = this.owner;
			if (!session || session.disposed || session.native?.map.target !== tab.tabId)
				return;
			session.cancelProgress();
			return session.enqueue(() => session.dispose());
		});
		eda.sys_MessageBus.subscribe(labTopic, async (cmd: Command | 'checkSchematic' | { project: string; frame: string; mqtt?: boolean; example?: ExampleId }) => {
			try {
				if (cmd === 'checkSchematic') {
					if (this.busy || this.pending) throw Error('正在读取或放置电路，请稍后再检查');
					await checkSchematic(tab => this.owner?.imagesForCheck(tab) ?? this.tabImages.get(tab));
					return;
				}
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
				if (page.page === 'schematic' && cmd === 'map') {
					const panel = await this.sourceMapping();
					await panel.open();
					return;
				}
				if (page.page !== 'schematic') throw Error('请先打开普通原理图');
				if (cmd === 'toggleCurrent') return toggleCurrent();
				if (cmd === 'toggleVoltageLabels' || cmd === 'toggleCurrentLabels') return toggleLabels(cmd);
				const controller = await this.current();
				await controller.enqueue(() => controller.execute(cmd));
			}
			catch (e) {
				if (cmd !== 'checkSchematic') return tell(e);
				const message = e instanceof Error ? e.message : String(e);
				const hint = message.includes('器件与引脚映射') || message.includes('已切换') ? ''
					: '\n\n核对本页器件、供电和接线。模型未识别时，打开「原理图 → 器件与引脚映射」。';
				await eda.sys_Dialog.showInformationMessage(message + hint, 'Prelude · 原理图待处理');
			}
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
				if (page.page !== 'schematic') return;
				if (item.getState_ComponentType?.() === 'netflag') {
					const uid = (await readSourceSimulation(await readPage())).flagIds.get(primitive);
					if (uid) return (await this.sourceMapping()).open(uid);
					return;
				}
				let controller: Controller;
				try {
					controller = await this.current();
				}
				catch (error) {
					// Offer a local mapping only. Never infer a power source from a connector.
					const props = item.getState_OtherProperty?.() ?? {};
					const identity = [item.getState_Designator?.(), props['Manufacturer Part'], props['Prelude Device'], props.Value].join(' ');
					const pins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(primitive) ?? [])
						.map(p => p.getState_PinName?.() ?? '');
					if (/(?:type[ -]?c|usb|prelude\.(?:dc|load))/i.test(identity)
						|| (pins.some(n => /^VBUS\d*$/i.test(n)) && pins.some(n => /^GND\d*$/i.test(n)))) {
						const data = await readSourceSimulation(await readPage());
						const symbol = data.raw.symbols.find(s => s.id === primitive);
						if (symbol) return (await this.sourceMapping()).open(symbol.uid);
					}
					// A half-wired drawing cannot own a simulation. Inspect just
					// this symbol, leaving the next start/preflight to validate it.
					{
						const now = await status();
						if (page.project !== now.project || page.frame !== now.frame || await showPinGuide(primitive))
							return;
					}
					const raw = (await readSourceSimulation(await readPage())).raw;
					const symbol = raw.symbols.find(p => p.id === primitive);
					if (symbol) return (await this.sourceMapping()).open(symbol.uid);
					throw error;
				}
				const view = controller.native;
				const uid = view?.bindingFor(primitive) ?? view?.instruments.find(item => item.body.id === primitive)?.uid;
				if (uid && await view?.active())
					await controller.inspectSelected(uid);
			}
			catch (e) { tell(e); }
		});
	}
}
