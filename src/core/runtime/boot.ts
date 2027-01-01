import { powerClock } from './power-clock.ts';
import { isSource } from '../devices/power.ts';
import type { RuntimeCircuit } from '../circuit/types.ts';
import type { Image, TimedChip } from '../contracts/index.ts';
import type { ModelEnvironment } from '../registry/index.ts';

type ProcessorBoard = Pick<RuntimeCircuit, 'controllers' | 'mcu'> & Partial<Pick<RuntimeCircuit, 'parts'>>;
export type ProcessorAssetReader = (file: string, uid: string) => Promise<Uint8Array>;

/** Check the complete assignment before starting any CPU. Each target inspects
 * its own binary again at boot, even if the host previously bound the image. */
export function validateImages(board: ProcessorBoard, env: ModelEnvironment, images: ReadonlyMap<string, Image>): Image {
	const ids = new Set(board.controllers.map(({ part }) => part.uid));
	if (!ids.size || ids.size !== board.controllers.length || !ids.has(board.mcu.uid))
		throw Error('主控 UID 重复或缺少索引主控');
	const missing = board.controllers.filter(({ part }) => !env.targets.matches(images.get(part.uid), part));
	if (missing.length)
		throw Error(`${missing.map(p => p.part.ref).join('、')} 尚未绑定匹配的固件`);
	if (images.size !== ids.size)
		throw Error('主控集合已变化，请重新绑定固件');
	return images.get(board.mcu.uid)!;
}

/** Release a partially assembled set. After a successful engine handoff the
 * processor clock owns secondary CPUs and the session owns its primary CPU. */
export function freeProcessors(cpus: Map<string, TimedChip>) {
	const pending = new Set(cpus.values());
	cpus.clear();
	const failures = [];
	for (const cpu of pending) {
		try { cpu.free(); }
		catch (error) { failures.push(error); }
	}
	if (failures.length) throw new AggregateError(failures, '处理器释放失败');
}

export async function bootProcessors(board: ProcessorBoard, env: ModelEnvironment,
	images: ReadonlyMap<string, Image>, asset: ProcessorAssetReader, engines?: ReadonlyMap<string, string>) {
	validateImages(board, env, images);
	for (const uid of engines?.keys() ?? []) {
		if (!board.controllers.some(c => c.part.uid === uid))
			throw Error('引擎选择不属于当前电路的主控 ' + uid);
	}
	// Capture all selections synchronously. Host maps can change while resources load.
	const assignments = board.controllers.map(({ part }) => {
		const target = env.targets.get(part.profile);
		const engine = engines?.get(part.uid) ?? target.engine;
		env.processors.get(engine, target.id);
		return { part, engine, image: images.get(part.uid)! };
	});
	const cpus = new Map<string, TimedChip>();
	try {
		for (const { part, image, engine } of assignments) {
			const uid = part.uid;
			const cpu = await env.targets.start(part, image, file => asset(file, uid), engine);
			cpus.set(uid, board.parts?.some(isSource) ? powerClock(cpu) : cpu);
		}
		if (new Set(cpus.values()).size !== assignments.length)
			throw Error('各主控必须拥有独立的处理器实例');
		return cpus;
	}
	catch (error) {
		try { freeProcessors(cpus); }
		catch (cleanup) {
			throw new AggregateError([error, cleanup], '启动失败，处理器释放未完成', { cause: error });
		}
		throw error;
	}
}
