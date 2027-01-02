import { contacts } from '../../core/devices/power.ts';
import type { InstrumentBinding } from './analyzer-device.ts';
import type { Simulation } from './session.ts';
import { probeMarkers, type Bubble } from './probe-markers.ts';
import type { LawLayer } from './law-markers.ts';
import { CurrentMarkers } from './current-markers.ts';
import { screenPositions } from './display-layout.ts';
import { componentMarkers } from './display-markers.ts';
import { displayReadings } from './readings.ts';
import { SheetDisplays } from './sheet-displays.ts';
import { buildSourceSimulation, sourceActive } from './source-simulation.ts';

import type { SourcePage } from './source-simulation.ts';
import { EmptyValues } from './simulation-values.ts';

type Drawing = Awaited<ReturnType<typeof buildSourceSimulation>>;

export async function openSourceSimulation(page: SourcePage) {
	if (!page.parentProjectUuid) throw Error('无法确定普通原理图所属工程');
	const view = new SchematicPage(page, await buildSourceSimulation(page));
	await view.ensure();
	return view;
}

// A page is bound to one real tab, document and project. No second drawing,
// host engine or persisted document mapping is involved.
export class SchematicPage {
	readonly schematic: SourcePage;
	readonly map;
	private drawing: Drawing;
	private displays?: SheetDisplays;
	private flows?: CurrentMarkers;
	probeBubble?: Bubble;
	lawLayer?: LawLayer;
	connected = false;
	ownsOutput = false;
	paused = false;
	emptyValues: string[] = [];

	constructor(page: SourcePage, data: Drawing) {
		this.schematic = page;
		this.drawing = data;
		this.map = { source: page.uuid, target: page.tabId,
			project: page.parentProjectUuid!, frame: page.uuid };
	}

	get board() { return this.drawing.board; }
	get instruments() { return this.drawing.instruments; }
	get terminals() { return this.drawing.terminals; }
	get sheetVersion() { return this.drawing.sheetVersion; }
	get sourceVersion() { return this.sheetVersion; }

	active(_reviewValues = false) { return sourceActive(this.schematic); }
	async ensure() {
		if (!await this.active()) throw Error('已切换原理图或工程');
	}
	async rebuild() {
		const next = await buildSourceSimulation(this.schematic);
		await this.ensure();
		this.drawing = next;
		this.emptyValues = [];
	}

	bindingFor(primitive: string) {
		return this.drawing.flagIds?.get(primitive) ?? this.drawing.raw?.symbols.find(p => p.id === primitive)?.uid;
	}

	partFor(primitive: string) { return this.board.parts.find(p => p.id === primitive); }

	instrument(uid: string) {
		return this.instruments.find(item => item.uid === uid);
	}

	uniqueRef(kind: InstrumentBinding['kind']) {
		const matches = this.instruments.filter(device => device.kind === kind);
		return matches.length === 1 ? matches[0].body.ref : undefined;
	}
	switchFor(primitive: string) {
		const uid = this.partFor(primitive)?.uid ?? this.drawing.flagIds?.get(primitive);
		return contacts(this.board).find(sw => sw.uid === uid);
	}

	// At small zoom levels the editor can select the designator over the
	// contact. Only a verified child of this page's switch may toggle it.
	async switchForDesignator(id: string) {
		if (!contacts(this.board).length)
			return;
		try {
			const label = await eda.sch_PrimitiveAttribute.get(id);
			if (label?.getState_Key() !== 'Designator')
				return;
			const sw = this.switchFor(label.getState_ParentPrimitiveId());
			if (sw && label.getState_Value() === sw.ref)
				return sw;
		}
		catch {
			// Unrelated primitives, such as wires, need not resolve as attributes.
		}
	}

	async preflight() {
		const base = { frame: this.map.frame, nativeErc: 'not-run' as const };
		try {
			const copy = await openSourceSimulation(this.schematic);
			await this.ensure();
			return {
				...base,
				ok: true,
				issues: [],
				parts: copy.board.parts.length,
				...(copy.board.warnings.length && { warnings: copy.board.warnings }),
				...(copy.board.omitted?.length && { partial: true, omitted: copy.board.omitted.map(p => p.ref) }),
				wires: copy.board.wires.length,
				analyzer: copy.uniqueRef('analyzer'),
				scope: copy.uniqueRef('scope'),
			};
		}
		catch (e) {
			await this.ensure();
			const issues = e instanceof EmptyValues
				? e.refs.map(ref => ({ code: 'empty-value', ref, property: 'Value' }))
				: [{ code: 'schematic', message: e instanceof Error ? e.message : String(e) }];
			return { ...base, ok: false, issues };
		}
	}

	syncStatus() {
		return { direct: true, synced: true, sheetVersion: this.sheetVersion };
	}

	connectOutputs(runId?: string) {
		this.connected = true;
		this.flows = new CurrentMarkers();
		if (this.board.pinSimulation) {
			this.displays = new SheetDisplays(this.map.target, eda.dmt_EditorControl, screenPositions(this.board),
				message => eda.sys_Message.showToastMessage(message, undefined, 5));
			if (runId)
				this.displays.bindRun(runId);
		}
	}

	async reset() {
		this.ownsOutput = false;
		this.paused = false;
		this.connected = false;
		const displays = this.displays;
		this.displays = undefined;
		this.flows = undefined;
		this.probeBubble = undefined;
		this.lawLayer = undefined;
		await displays?.close();
	}

	async renderDisplays(sim: Simulation, force = false, runId?: string, sampleSeq?: number) {
		if (this.displays && this.ownsOutput && this.connected) {
			await this.displays.refresh(() => displayReadings(sim), force, runId, sampleSeq, () => {
				const layer = this.lawLayer;
				const flow = this.flows?.read(this.board, sim, Date.now(), layer);
				const components = componentMarkers(this.board, sim, { leds: true, switches: true, groups: flow?.groups });
				const probeKey = flow && this.probeBubble ? probeMarkers(this.probeBubble, flow.groups) : '';
				return flow ? { key: components.key + flow.key + probeKey, marks: components.marks, groups: flow.groups } : components;
			});
		}
	}
}
