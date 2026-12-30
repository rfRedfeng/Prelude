import type { Board, Wire } from './board.ts';
import type { Connection, Terminal } from './probes.ts';
import { instrumentProperties, lab, logic } from './instrument-library.ts';
import { body } from './registry.ts';

// One native schematic primitive owns all five pins. Neither a net name
// nor a previous assignment can connect a channel to a solver node.
export const instrumentKey = 'Cosim Instrument';
const { model: kind } = logic;
export const channels = logic.pins.map(pin => pin.name);
export interface AnalyzerBody {
	id: string;
	ref: string;
	header: boolean;
	pins: { channel: string; x: number; y: number }[];
}

export function isAnalyzer(p: ISCH_PrimitiveComponent) {
	return p.getState_OtherProperty()?.[instrumentKey] === kind;
}

// The host can reject an empty Value before the extension receives START.
// Only re-conversion may repair a legacy LA4 that our provider created.
export async function restoreAnalyzerValue(parts: ISCH_PrimitiveComponent[], ensure: () => Promise<void>) {
	const matches = parts.filter(isAnalyzer);
	if (matches.length !== 1)
		return;
	const saved = matches[0];
	const props = saved.getState_OtherProperty();
	if (props?.['Cosim Port'] !== logic.name || String(props.Value ?? '').trim())
		return;
	const expected = await readAnalyzer(saved);
	const api = eda.sch_PrimitiveComponent;
	await ensure();
	const current = await api.get(expected.id);
	const attrs = current?.getState_OtherProperty();
	if (!current || attrs?.['Cosim Port'] !== logic.name || String(attrs.Value ?? '').trim()
		|| JSON.stringify(await readAnalyzer(current)) !== JSON.stringify(expected)) {
		throw new Error('逻辑分析仪已变动，请重新核验');
	}
	await ensure();
	const updated = await api.modify(expected.id, { otherProperty: { ...attrs, Value: logic.name } });
	const check = await api.get(expected.id);
	if (!updated || check?.getState_OtherProperty()?.Value !== logic.name
		|| JSON.stringify(await readAnalyzer(check)) !== JSON.stringify(expected)) {
		throw new Error(`${expected.ref} 型号未写入，请检查仿真图的“值”属性`);
	}
}

export async function readAnalyzer(p: ISCH_PrimitiveComponent): Promise<AnalyzerBody> {
	const props = p.getState_OtherProperty();
	const ref = p.getState_Designator() ?? '';
	const id = p.getState_PrimitiveId();
	const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
	const header = props?.['Cosim Port'] === 'C138801';
	if (!isAnalyzer(p) || !/^LA[1-9]\d*$/.test(ref) || pins?.length !== channels.length
		|| props?.['Sim Model'] !== body('probe').uuid || props?.['Sim Model Title'] !== 'PRV') {
		throw new Error('分析仪身份、模型或输入脚数量已改变');
	}
	const points = channels.map((channel, index) => {
		const pin = pins.find(q => String(q.getState_PinNumber()) === String(index + 1));
		if (!pin || (!header && pin.getState_PinName() !== channel))
			throw new Error(`${ref} 缺少第 ${index + 1} 脚 ${channel}`);
		return { channel, x: pin.getState_X(), y: pin.getState_Y() };
	});
	if (new Set(points.map(q => `${q.x},${q.y}`)).size !== channels.length)
		throw new Error('分析仪输入脚重叠');
	return { id, ref, pins: points, header };
}

function at(wire: Wire, x: number, y: number) {
	const path = wire.line.flat();
	for (let i = 0; i < path.length; i += 2) {
		if (path[i] === x && path[i + 1] === y)
			return true;
	}
	return false;
}

// Only a real wire endpoint (including a split/T junction) reaches a pin.
// A line merely crossing the body is not a connection.
export function analyzerInputs(meter: AnalyzerBody, board: Board, pads: Terminal[], grounds = new Set<string>()): Connection[] {
	const clips: Connection[] = [];
	for (const pin of meter.pins) {
		const paths = board.wires.filter(w => at(w, pin.x, pin.y));
		if (pin.channel === 'GND' && grounds.has(`${pin.x},${pin.y}`) && !paths.length) {
			clips.push({ ...pin, label: 'GND', net: 'GND', id: 'GND', primitive: meter.id, ref: meter.ref });
			continue;
		}
		if (!paths.length)
			continue;
		const wire = paths[0];
		const ends = pads.filter(p => at(wire, p.x, p.y));
		if (paths.length !== 1 || !ends.length || new Set(ends.map(p => p.net)).size !== 1)
			throw new Error(`${meter.ref}.${pin.channel} 接线不唯一，请检查实际导线`);
		const first = ends[0];
		if (pin.channel === 'GND' && first.net !== 'GND')
			throw new Error(`${meter.ref} 的 1 脚必须接电路参考地`);
		clips.push({ ...first, ...pin, primitive: meter.id, ref: meter.ref });
	}
	return clips;
}

export async function insertAnalyzer(board: Board, ensure: () => Promise<void>) {
	await ensure();
	const api = eda.sch_PrimitiveComponent;
	const existing = await api.getAll('part' as ESCH_PrimitiveComponentType, false);
	const found = existing.find(isAnalyzer);
	if (found)
		return readAnalyzer(found);
	if (existing.some(p => p.getState_Designator() === 'LA1'))
		throw new Error('LA1 位号已被占用');
	const library = await eda.lib_LibrariesList.getSystemLibraryUuid();
	if (!library)
		throw new Error('无法读取系统库');
	const x = Math.ceil((Math.max(...existing.map(p => p.getState_X()), ...board.parts.flatMap(p => p.pins.map(q => q.x))) + 140) / 10) * 10;
	const y = Math.round(board.mcu.y / 10) * 10;
	const placed = await lab.place(logic, x, y, ensure);
	const pid = placed.getState_PrimitiveId();
	try {
		const otherProperty = {
			...placed.getState_OtherProperty(),
			...instrumentProperties(logic, library),
		};
		await ensure();
		if (!await api.modify(pid, { designator: 'LA1', name: '逻辑分析仪', otherProperty }))
			throw new Error('未能绑定分析仪');
		await ensure();
		const current = await api.get(pid);
		if (!current || current.getState_OtherProperty()?.Value !== logic.name)
			throw new Error('LA1 的“值”未保存，请检查扩展库与 ERC');
		return await readAnalyzer(current);
	}
	catch (error) {
		await ensure();
		await api.delete([pid]);
		throw error;
	}
}
