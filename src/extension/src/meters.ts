import type { AnalyzerBody } from './analyzer-device.ts';
import type { Board } from './board.ts';
import { isAnalyzer, readAnalyzer } from './analyzer-device.ts';
import { managed } from './probes.ts';
import { body } from './registry.ts';
import { isScope, readScope } from './scope-device.ts';

// The Pro 4.1.128 netlist exporter uses the designator prefix to recognize
// instruments. A model UUID alone is insufficient (LA2 vs PRV1).
export function meterKind(model: string, ref: string, uuid: string) {
	const entry = [
		['PRV', 'PRV', 'probe'],
		['PRX', 'PRX', 'logicProbe'],
		['Scope', 'OSC', 'oscilloscope'],
		['Ground', 'GND', 'meterGround'],
	].find(([name]) => name === model);
	if (!entry || body(entry[2]).uuid !== uuid)
		throw new Error(`${ref} 不在已配对器件中`);
	if (!new RegExp(`^${entry[1]}[1-9]\\d*$`).test(ref))
		throw new Error(`${ref} 请使用 ${entry[1]} 加数字的原生位号，避免启动探针超时`);
	return model;
}

export async function instruments(parts: ISCH_PrimitiveComponent[], ids: Set<string>) {
	const extras = parts.filter(p => !ids.has(p.getState_PrimitiveId()));
	const refs = new Set(parts.filter(p => !extras.includes(p)).map(p => p.getState_Designator()));
	const grounds = new Set<string>();
	const returns = new Set<string>();
	const tips: string[] = [];
	let analyzer: AnalyzerBody | undefined;
	let scope: AnalyzerBody | undefined;
	for (const p of extras) {
		const props = p.getState_OtherProperty();
		const ref = p.getState_Designator() || '';
		if (props?.CosimUID || refs.has(ref))
			throw new Error(`${ref} 仪器身份冲突`);
		refs.add(ref);
		if (isAnalyzer(p)) {
			if (analyzer)
				throw new Error('当前只支持一台独立逻辑分析仪');
			analyzer = await readAnalyzer(p);
			continue;
		}
		if (isScope(p)) {
			if (scope)
				throw new Error('当前图页只支持一台 EDA-Cosim 示波器');
			scope = await readScope(p);
			continue;
		}
		const kind = meterKind(String(props?.['Sim Model Title']), ref, String(props?.['Sim Model']));
		const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(p.getState_PrimitiveId());
		if (pins?.length !== (kind === 'Scope' ? 6 : 1))
			throw new Error(`${ref} 仪器端点异常`);
		for (const pin of pins) {
			const at = [pin.getState_X(), pin.getState_Y()].join(',');
			if (kind === 'Ground') {
				if (grounds.has(at))
					throw new Error('仪器地重复');
				grounds.add(at);
			}
			else if (kind === 'Scope' && pin.getState_PinNumber() === '5') {
				returns.add(at);
			}
			else if (!managed(p)) {
				tips.push(at);
			}
		}
	}
	// The two extension instruments add high-impedance branches without
	// asking the host to deliver native probe frames.
	const wireEnds = [...tips];
	for (const meter of [analyzer, scope]) {
		for (const { channel, x, y } of meter?.pins ?? []) {
			const point = `${x},${y}`;
			wireEnds.push(point);
			if (channel === 'GND')
				returns.add(point);
		}
	}
	if ([...grounds].some(g => !returns.has(g)))
		throw new Error('额外地符号必须直接连接仪器 GND');
	return { analyzer, scope, wireEnds, tips, grounds, mapped: parts.filter(p => ids.has(p.getState_PrimitiveId())) };
}

export function measuredPins(board: Board, tips: string[], grounds: Set<string>) {
	const measured: number[] = [];
	for (const [io, net] of board.gpio) {
		const line = board.wires[Number(net.slice(5))]?.line.flat() ?? [];
		for (let i = 0; i < line.length; i += 2) {
			const point = [line[i], line[i + 1]].join(',');
			if (grounds.has(point))
				throw new Error(`GPIO${io} 与仪器地重叠`);
			if (tips.includes(point) && !measured.includes(io))
				measured.push(io);
		}
	}
	return measured;
}

// In a paired drawing even identically numbered pads on different chips may
// be on opposite sides of a series resistor. The editor may also put a tip
// on a junction without a GPIO. Resolve the wire from verified endpoints.
export function measuredNetworks(board: Board, tips: string[], grounds: Set<string>) {
	const pins = new Map<string, string>();
	const measured = new Set<string>();
	if (!tips.length && !grounds.size)
		return measured;
	for (const part of board.parts) {
		for (const { number, x, y } of part.pins) {
			const net = part.nets[Number(number)];
			if (net && !net.startsWith('\0'))
				pins.set(`${x},${y}`, net);
		}
	}
	const tipsAt = new Set(tips);
	for (const wire of board.wires) {
		const points = wire.line.flat();
		const names = new Set<string>();
		let signal = false;
		let ground = false;
		for (let i = 0; i < points.length; i += 2) {
			const point = `${points[i]},${points[i + 1]}`;
			const name = pins.get(point);
			if (name)
				names.add(name);
			signal ||= tipsAt.has(point);
			ground ||= grounds.has(point);
		}
		if (!ground && !signal)
			continue;
		const [net] = names;
		if (names.size !== 1)
			throw new Error('探针所在导线未对应唯一的已建模网络');
		if (ground && net !== 'GND')
			throw new Error('仪器地与信号或电源重叠');
		if (signal)
			measured.add(net);
	}
	return measured;
}
