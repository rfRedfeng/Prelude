import type { Board } from './board.ts';
import type { Clip } from './signals/recorder.ts';
import { body, definition } from './registry.ts';
import { simulationFlags } from './simulation-symbol.ts';
import { copyValue } from './simulation-values.ts';

const tag = 'Cosim Analyzer';
const owner = 'LA1';
const key = 'Cosim Channel';
const channelNames = ['GND', 'D0', 'D1', 'D2', 'D3'];

export interface Terminal {
	id: string;
	label: string;
	net: string;
	x: number;
	y: number;
}
export interface Connection extends Terminal, Clip { primitive: string; ref: string }

// Return BOTH sides of an inline component. The labels describe the
// schematic, never which bus or protocol might be active on that pin.
export function terminals(board: Board, source: Board) {
	const points: Terminal[] = [];
	for (const part of board.parts) {
		const actual = source.parts.find(p => p.uid === part.uid)!;
		for (const pin of part.pins) {
			const n = Number(pin.number);
			const net = part.nets[n];
			if (!net || net.startsWith('\0') || points.some(p => p.x === pin.x && p.y === pin.y))
				continue;
			const pad = definition(part.profile).pins.find(p => p.number === pin.number)!;
			const pinLabel = pad.label === pin.number ? '' : ` ${pad.label}`;
			const name = actual.nets[n];
			const label = `${part.ref}.${part.physical?.[pin.number] ?? pin.number}${pinLabel}${name && !name.startsWith('\0') ? ` · ${name}` : ''}`;
			points.push({ id: JSON.stringify([part.uid, pin.number]), label, net, x: pin.x, y: pin.y });
		}
	}
	return points;
}

export function managed(p: ISCH_PrimitiveComponent) {
	return p.getState_OtherProperty()?.[tag] === owner;
}

export async function readClips(parts: ISCH_PrimitiveComponent[], available: Terminal[]) {
	const clips: Connection[] = [];
	for (const p of parts.filter(managed)) {
		const primitive = p.getState_PrimitiveId();
		const props = p.getState_OtherProperty();
		const channel = String(props?.[key]);
		const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(primitive);
		const pin = pins?.[0];
		const tip = pin && available.find(t => t.x === pin.getState_X() && t.y === pin.getState_Y());
		if (!tip || pins?.length !== 1 || props?.['Sim Model'] !== body('logicProbe').uuid || !channelNames.includes(channel)
			|| clips.some(c => c.channel === channel || c.id === tip.id) || (channel === 'GND' && tip.net !== 'GND')) {
			throw new Error(`逻辑分析仪 ${channel} 探头未接到有效引脚，请核对图上的探针`);
		}
		clips.push({ ...tip, primitive, channel, ref: p.getState_Designator()! });
	}
	return clips.sort((a, b) => channelNames.indexOf(a.channel) - channelNames.indexOf(b.channel));
}

// Native one-pin probes are the movable heads of one instrument. Keep the
// PRX prefix required by the host exporter. Never change the signal wire.
export async function placeClips(ensure: () => Promise<void>, before: Connection[], available: Terminal[], assignment: Record<string, string>) {
	const wanted = channelNames.flatMap((channel) => {
		const id = assignment[channel];
		if (!id)
			return [];
		const tip = available.find(t => t.id === id);
		if (!tip || (channel === 'GND' && tip.net !== 'GND'))
			throw new Error('参考夹须接 GND，信号夹须接已布线的引脚');
		return [{ ...tip, channel }];
	});
	if (wanted.length && (!wanted.some(t => t.channel === 'GND') || wanted.length < 2))
		throw new Error('请连接 GND 和至少一根信号线');
	if (new Set(wanted.map(t => t.id)).size !== wanted.length)
		throw new Error('两个夹子不能占用同一个引脚');
	await ensure();
	const api = eda.sch_PrimitiveComponent;
	const libraryUuid = await eda.lib_LibrariesList.getSystemLibraryUuid();
	if (!libraryUuid)
		throw new Error('无法读取系统探针库');
	const parts = await api.getAll('part' as ESCH_PrimitiveComponentType, false);
	const used = new Set(parts.map(p => p.getState_Designator()));
	const created: string[] = [];
	const moved: { primitive: string; x: number; y: number }[] = [];
	const deviceUuid = body('logicProbe').deviceUuid;
	if (!deviceUuid)
		throw new Error('缺少逻辑探针的系统器件编号');
	try {
		for (const tip of wanted) {
			const old = before.find(c => c.channel === tip.channel);
			if (old?.id === tip.id)
				continue;
			await ensure();
			let pid = old?.primitive;
			if (old) {
				const existing = await api.get(old.primitive);
				if (!existing || !managed(existing))
					throw new Error('探头实例已改变');
				const x = existing.getState_X();
				const y = existing.getState_Y();
				moved.push({ primitive: old.primitive, x, y });
				if (!await api.modify(old.primitive, { x: x + tip.x - old.x, y: y + tip.y - old.y }))
					throw new Error('未能移动探头');
			}
			else {
				const device = await api.create({ libraryUuid, uuid: deviceUuid }, tip.x, tip.y, undefined, 0, false, ...simulationFlags);
				if (!device)
					throw new Error('无法放置逻辑探针');
				pid = device.getState_PrimitiveId();
				created.push(pid);
				const pins = await api.getAllPinsByPrimitiveId(pid);
				if (pins?.length !== 1 || device.getState_OtherProperty()?.['Sim Model'] !== body('logicProbe').uuid)
					throw new Error('系统库探针模型或针脚不匹配');
				// The symbol origin may be displaced from the actual PRX tip.
				const x = device.getState_X() + tip.x - pins[0].getState_X();
				const y = device.getState_Y() + tip.y - pins[0].getState_Y();
				let i = 1;
				while (used.has(`PRX${i}`)) i++;
				const designator = `PRX${i}`;
				used.add(designator);
				await ensure();
				const name = `逻辑分析仪 ${tip.channel}`;
				const props = { ...device.getState_OtherProperty(), [tag]: owner, [key]: tip.channel, Instrument: name };
				if (!await api.modify(pid, { x, y, designator, name, otherProperty: copyValue(props, undefined, 'PRX') }))
					throw new Error('无法绑定探头');
				const attrs = await eda.sch_PrimitiveAttribute.getAll(pid);
				const label = attrs.find(a => a.getState_Key() === 'Instrument') ?? attrs.find(a => a.getState_Key() === 'Name' && a.getState_Value() === name);
				if (label) {
					await ensure();
					await eda.sch_PrimitiveAttribute.modify(label.getState_PrimitiveId(), {
						valueVisible: true,
						keyVisible: false,
						x: tip.x + 6,
						y: tip.y + 19,
						fontSize: 6,
					});
				}
			}
			await ensure();
			const verified = await api.get(pid!);
			if (!verified || (await readClips([verified], available))[0]?.id !== tip.id)
				throw new Error('探针回读与接线位置不符');
		}
		const remove = before.filter(c => !wanted.some(t => t.channel === c.channel));
		if (remove.length) {
			for (const probe of remove) {
				await ensure();
				const instance = await api.get(probe.primitive);
				if (!instance || !managed(instance))
					throw new Error('探头身份已变，停止移除');
			}
			await ensure();
			if (!await api.delete(remove.map(c => c.primitive)))
				throw new Error('移除探头失败');
		}
	}
	catch (error) {
		await ensure();
		if (created.length)
			await api.delete(created);
		for (const c of moved) {
			await ensure();
			await api.modify(c.primitive, { x: c.x, y: c.y });
		}
		throw error;
	}
}
