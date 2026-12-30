import type { Board } from './board.ts';
import type { Electrical } from './circuit.ts';
import type { Input, Variation } from './environment.ts';
import type { Simulation } from './session.ts';
import { solve } from './circuit.ts';
import { validVariation } from './environment.ts';

type SensorCommand
	= | { type: 'input'; uid: string; name: string; value: number }
		| { type: 'variation'; uid: string; config: Variation | null };
interface ElectricalCommand { type: 'electrical'; uid: string; value: number }
export type Adjustment = SensorCommand | ElectricalCommand;

export interface AdjustmentContext {
	session?: Simulation;
	board: Board;
	standalone: boolean;
	electrical: Electrical;
	settings: Map<string, Input[]>;
	variations: Map<string, Variation>;
	record: (message: string) => void;
}

// Undefined leaves the current display alone: a stale target is ignored,
// and a live engine publishes its new readings at the next solver step.
export type AdjustmentResult
	= | { kind: 'error'; message: string }
		| { kind: 'dc'; electrical: Electrical }
		| { kind: 'sensor' }
		| undefined;

function sensor(command: SensorCommand, ctx: AdjustmentContext): AdjustmentResult {
	const { uid } = command;
	const { session, board, settings, variations } = ctx;
	const part = board.sensors.find(p => p.uid === uid);
	const fields = settings.get(uid);
	const device = session?.sensorFor(uid);
	if (!part || !fields || (session && !device))
		return;
	if (command.type === 'variation') {
		if (command.config === null) {
			// Keep the latest simulated values when switching back to manual.
			for (const [index, field] of fields.entries())
				field.value = device?.inputs[index].value ?? field.value;
			variations.delete(uid);
		}
		else if (validVariation(fields, command.config)) {
			// Editing the amplitude must not jump back to the last manual value.
			if (device && variations.has(uid)) {
				for (const [index, field] of fields.entries())
					field.value = device.inputs[index].value;
			}
			variations.set(uid, command.config);
		}
		else {
			return { kind: 'error', message: '请检查上下限、每次波动幅度和周期' };
		}
		ctx.record(part.ref + (command.config ? ' · 定时随机' : ' · 切换手动'));
	}
	else {
		const field = fields.find(i => i.name === command.name);
		const value = command.value;
		if (variations.has(uid) || !field || !Number.isFinite(value) || value < field.min || value > field.max)
			return { kind: 'error', message: '请切换到手动并检查输入范围' };
		field.value = value;
		ctx.record(`${part.ref} · 设置模型输入 ${field.name} = ${String(value)}`);
	}
	if (session && device)
		device.environment.configure(session.cpu.cycles() / session.cpu.cycles_per_us(), fields, variations.get(uid));
	return { kind: 'sensor' };
}

export function adjustLoad(session: Simulation, uid: string, ohms: number) {
	if (!session.engine)
		throw new Error('电阻调整需要运行中的电气内核');
	session.engine.setLoad(uid, ohms);
	session.electrical.resistance.set(uid, ohms);
	const load = session.state.loads.find(p => p.uid === uid);
	if (load) {
		load.r = ohms;
		load.ma = load.drop = null;
	}
}

function electrical({ uid, value }: ElectricalCommand, ctx: AdjustmentContext): AdjustmentResult {
	const { session, board, standalone } = ctx;
	const supply = uid === board.mcu.uid;
	if (standalone && supply)
		return { kind: 'error', message: '联算供电由图上电源决定' };
	if (standalone && value < 1)
		return { kind: 'error', message: '联算阻值不能小于 1 Ω' };
	try {
		if (session?.engine) {
			adjustLoad(session, uid, value);
			ctx.record(`联算电阻调整 · ${value} Ω`);
			return;
		}
		// Validate on a copy before replacing the controller's DC settings.
		const next = { ...ctx.electrical, resistance: new Map(ctx.electrical.resistance) };
		if (supply)
			next.vdd = value;
		else if (board.resistors.some(p => p.uid === uid))
			next.resistance.set(uid, value);
		else return;
		solve(board, new Set(), 0, 0, next);
		session?.sync(next);
		ctx.record(`${standalone ? '联算电阻' : '直流模型'} · ${board.parts.find(p => p.uid === uid)?.ref} → ${value}${supply ? ' V' : ' Ω'}`);
		return { kind: 'dc', electrical: next };
	}
	catch (error) {
		return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
	}
}

export function adjust(command: Adjustment, ctx: AdjustmentContext): AdjustmentResult {
	return command.type === 'electrical' ? electrical(command, ctx) : sensor(command, ctx);
}
