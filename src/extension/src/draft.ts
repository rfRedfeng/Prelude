import type { readRawPage } from './sheet.ts';
import { canonicalWire, routes } from './instrument-wires.ts';
import { placementAngle, placementResolver } from './placement.ts';
import { simulationFlags } from './simulation-symbol.ts';

export type Source = Awaited<ReturnType<typeof readRawPage>>;

type Props = Record<string, string | number | boolean>;

function check(value: unknown, message: string): asserts value {
	if (!value)
		throw new Error(message);
}

const id = (p: { getState_PrimitiveId: () => string }) => p.getState_PrimitiveId();
const indexKey = 'CosimDraftIndex';
const invalid = '仿真草稿已被改动或不属于当前原图，未覆盖';

// A property in Pro 4.1 is limited to 255 characters. Keep the index on
// one real component, never on the user's sheet frame.
function pack(value: unknown) {
	const pieces = JSON.stringify(value).match(/[\s\S]{1,210}/gu)!;
	check(pieces.length <= 512, '草稿索引过大');
	return Object.fromEntries([[indexKey, String(pieces.length)], ...pieces.map((p, i) => [`${indexKey}_${i}`, p])]);
}

function properties(props: Props) {
	return Object.entries(props).filter(([key]) => !key.startsWith(indexKey)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function wireIds(props: Props): string[] {
	const size = Number(props[indexKey]);
	check(Number.isInteger(size) && size > 0 && size <= 512, invalid);
	try {
		const encoded = Array.from({ length: size }, (_, i) => props[`${indexKey}_${i}`]).join('');
		const ids = JSON.parse(encoded)?.wires;
		check(Array.isArray(ids), invalid);
		return ids;
	}
	catch {
		throw new Error(invalid);
	}
}

async function checkWires(ids: string[], raw: Source['wires'], components: Set<string>) {
	const api = eda.sch_PrimitiveWire;
	check(ids.length === raw.length && new Set(ids).size === ids.length && ids.every(s => typeof s === 'string' && s && !components.has(s)), invalid);
	// getAll() can be empty on SimulIDE pages. Relevance discovers extra
	// parents but never establishes that a wire exists or is connected.
	const attrs = await eda.sch_PrimitiveAttribute.getAll();
	const parents = attrs.filter(a => a.getState_Key() === 'Relevance').map(a => a.getState_ParentPrimitiveId());
	const expected = new Set(ids);
	check(parents.every(key => components.has(key) || expected.has(key)), '仿真页有额外导线或属性');
	const listed = await api.getAll();
	check(listed.every(w => expected.has(id(w))), '仿真页有额外导线');
	const direct = ids.length ? (await api.get(ids) ?? []).filter(Boolean) : [];
	const byId = new Map(direct.map(w => [id(w), w]));
	check(byId.size === ids.length && ids.every((key, i) => {
		const wire = byId.get(key);
		return wire && canonicalWire({ line: wire.getState_Line(), net: wire.getState_Net() }) === canonicalWire(raw[i]);
	}), '仿真草稿导线或网络与原图不符');
}

export class Draft {
	raw: Source;
	project: string;
	source: string;
	target: string;
	frame: string;
	bodies = new Map<string, string>();
	private wires: string[] = [];
	private resolvePlacement: ReturnType<typeof placementResolver>;

	constructor(raw: Source, project: string, source: string, target: string, frame: string) {
		this.raw = raw;
		this.resolvePlacement = placementResolver(raw);
		this.project = project;
		this.source = source;
		this.target = target;
		this.frame = frame;
	}

	async active() {
		const project = await eda.dmt_Project.getCurrentProjectInfo();
		const info = await eda.dmt_SelectControl?.getCurrentDocumentInfo();
		const frames = (await eda.sch_PrimitiveComponent.getAll()).filter(p => p.getState_ComponentType() === 'sheet');
		return project?.uuid === this.project && (info?.documentType ?? 9) === 9 && (!info?.tabId || info.tabId === this.target)
			&& frames.length === 1 && id(frames[0]) === this.frame;
	}

	private async ensure() {
		check(await this.active(), '已离开配对的仿真草稿页');
	}

	private markers(uid: string) {
		return { CosimDraft: this.source, CosimUID: uid, CosimDraftTarget: this.target, CosimDraftFrame: this.frame };
	}

	private index(bodies: Map<string, string>, attrs: Map<string, Props>, wires: string[]) {
		return pack({
			project: this.project,
			bodies: [...bodies.keys()].sort().map(uid => [uid, bodies.get(uid), properties(attrs.get(uid)!)]),
			wires,
		});
	}

	private async contents() {
		await this.ensure();
		const groups = await Promise.all([
			eda.sch_PrimitiveArc?.getAll(),
			eda.sch_PrimitiveRectangle?.getAll(),
			eda.sch_PrimitiveObject?.getAll(),
			eda.sch_PrimitiveBus?.getAll(),
			eda.sch_PrimitiveCircle?.getAll(),
			eda.sch_PrimitivePolygon?.getAll(),
			eda.sch_PrimitiveText?.getAll(),
		]);
		check(!groups.some(group => group?.length), '仿真草稿含额外图元');
		const all = await eda.sch_PrimitiveComponent.getAll();
		const parts = all.filter(p => p.getState_ComponentType() === 'part');
		check(all.length === parts.length + 1 && all.some(p => id(p) === this.frame && p.getState_ComponentType() === 'sheet'), invalid);
		return parts;
	}

	private async connect(bodies: Map<string, string>, attrs: Map<string, Props>, ids: string[]) {
		for (const wire of this.raw.wires) {
			await this.ensure();
			const w = await eda.sch_PrimitiveWire.create(routes(wire), wire.net || undefined);
			check(w && id(w), '无法复制原图导线');
			ids.push(id(w));
		}
		const uid = [...bodies.keys()].sort()[0];
		const base = Object.fromEntries(properties(attrs.get(uid)!));
		const otherProperty = { ...base, ...this.index(bodies, attrs, ids) };
		await this.ensure();
		check(await eda.sch_PrimitiveComponent.modify(bodies.get(uid)!, { otherProperty }), '无法保存草稿索引');
		await this.verify();
	}

	async show() {
		if ((await this.contents()).length)
			return this.verify();
		await checkWires([], [], new Set([this.frame]));
		const { symbols, components, wires, devices } = this.raw;
		check(symbols.length && new Set(symbols.map(s => s.uid)).size === symbols.length, '原图缺少器件或实例重复');
		for (const s of symbols) {
			const d = devices.get(s.uid);
			check(s.uid && s.ref && d?.libraryUuid && d.uuid && components[s.uid]?.props, `${s.ref} 缺少源器件信息`);
		}
		for (const wire of wires) canonicalWire(wire);
		const placements: Source['devices'] = new Map();
		for (const s of symbols)
			placements.set(s.uid, await this.resolvePlacement(s.uid, s.ref, devices.get(s.uid)!));
		check(!(await this.contents()).length, invalid);
		await checkWires([], [], new Set([this.frame]));
		const api = eda.sch_PrimitiveComponent;
		const bodies = new Map<string, string>();
		const attrs = new Map<string, Props>();
		const ids: string[] = [];
		try {
			for (const s of symbols) {
				const device = placements.get(s.uid)!;
				const { libraryUuid, uuid, subpart } = device;
				await this.ensure();
				const p = await api.create({ libraryUuid, uuid }, s.x, s.y, subpart, placementAngle(device, s.rotation), s.mirror, ...simulationFlags);
				check(p && id(p), `无法放置原器件 ${s.ref}`);
				bodies.set(s.uid, id(p));
				const props = { ...p.getState_OtherProperty(), ...this.markers(s.uid) };
				const value = components[s.uid].props.Value;
				const otherProperty = value === undefined ? props : { ...props, Value: value };
				attrs.set(s.uid, otherProperty);
				await this.ensure();
				check(await api.modify(id(p), { designator: s.ref, otherProperty }), `无法还原 ${s.ref} 属性`);
			}
			await this.connect(bodies, attrs, ids);
		}
		catch (error) {
			// Never clear the page. Roll back only IDs returned by this call.
			if (ids.length && await this.active())
				await eda.sch_PrimitiveWire.delete(ids).catch(() => false);
			if (bodies.size && await this.active())
				await api.delete([...bodies.values()]).catch(() => false);
			throw error;
		}
	}

	private async inspect() {
		const parts = await this.contents();
		const { symbols, components, devices } = this.raw;
		check(parts.length && parts.length === symbols.length, invalid);
		const bodies = new Map<string, string>();
		const attrs = new Map<string, Props>();
		const source = new Map(symbols.map(s => [s.uid, s]));
		for (const p of parts) {
			const props = p.getState_OtherProperty();
			const uid = props?.CosimUID;
			check(props && typeof uid === 'string' && uid && !bodies.has(uid) && Object.entries(this.markers(uid)).every(([k, v]) => props[k] === v), invalid);
			const s = source.get(uid);
			const device = devices.get(uid);
			const actual = p.getState_Component();
			const original = components[uid]?.props;
			check(s && device && original && actual?.libraryUuid === device.libraryUuid && actual.uuid === device.uuid
				&& (!device.subpart || p.getState_SubPartName() === device.subpart)
				&& (!original.Symbol || p.getState_Symbol()?.uuid === original.Symbol)
				&& p.getState_Designator() === s.ref && p.getState_X() === s.x && p.getState_Y() === s.y
				&& p.getState_Rotation() === s.rotation && p.getState_Mirror() === s.mirror
				&& p.getState_AddIntoBom() && p.getState_AddIntoPcb()
				&& (original.Value === undefined || original.Value === props.Value), invalid);
			const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id(p));
			const anchors = pins?.map(pin => [pin.getState_PinNumber(), pin.getState_X(), pin.getState_Y()]).sort();
			check(JSON.stringify(anchors) === JSON.stringify(s.pins.map(q => [q.number, q.x, q.y]).sort()), `${s.ref} 引脚与原图不符`);
			bodies.set(uid, id(p));
			attrs.set(uid, props);
		}
		const first = [...bodies.keys()].sort()[0];
		const props = attrs.get(first)!;
		const ids = wireIds(props);
		const index = this.index(bodies, attrs, ids);
		for (const [uid, values] of attrs) {
			const keys = Object.keys(values).filter(k => k.startsWith(indexKey));
			check(uid === first ? keys.length === Object.keys(index).length && keys.every(k => values[k] === index[k]) : !keys.length, invalid);
		}
		check(new Set(bodies.values()).size === parts.length, invalid);
		return { bodies, attrs, ids };
	}

	async verify() {
		const { bodies, ids } = await this.inspect();
		await checkWires(ids, this.raw.wires, new Set([this.frame, ...bodies.values()]));
		await this.ensure();
		this.bodies = bodies;
		this.wires = ids;
	}

	// A failed second delete may leave all components intact without
	// wires. Restore only a complete, verified set or a fully blank page.
	private async recover() {
		if (!(await this.contents()).length)
			return this.show();
		const { bodies, attrs, ids } = await this.inspect();
		check([...bodies].every(([uid, key]) => this.bodies.get(uid) === key) && JSON.stringify(ids) === JSON.stringify(this.wires), invalid);
		const existing = ids.length ? await eda.sch_PrimitiveWire.get(ids) : [];
		if (existing.some(Boolean))
			return this.verify();
		await checkWires([], [], new Set([this.frame, ...bodies.values()]));
		await this.connect(bodies, attrs, []);
	}

	async withdraw() {
		await this.verify();
		const ids = [...this.bodies.values()];
		try {
			if (this.wires.length)
				check(await eda.sch_PrimitiveWire.delete(this.wires), '仿真草稿导线撤回失败');
			await this.ensure();
			check(await eda.sch_PrimitiveComponent.delete(ids), '仿真草稿器件撤回失败');
			check(!(await this.contents()).length, '仿真页尚有器件');
			await checkWires([], [], new Set([this.frame]));
		}
		catch (error) {
			try {
				await this.recover();
			}
			catch {
				throw new Error('仿真草稿撤回中断，无法确认已还原，请检查目标页', { cause: error });
			}
			throw error;
		}
		this.bodies.clear();
		this.wires = [];
	}
}
