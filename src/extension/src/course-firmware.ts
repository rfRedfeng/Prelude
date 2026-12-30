import type { Board } from './board.ts';
import type { Image } from './firmware.ts';
import { targets } from './firmware.ts';

declare const COSIM_F429: boolean;
const active = typeof COSIM_F429 !== 'undefined' && COSIM_F429;
const examples = {
	courseDemo: ['双灯与混编', 'normal'],
	courseMode: ['漏配 PB1', 'one-output'],
	courseSave: ['破坏 R4', 'corrupt'],
	courseSensor: ['外接 SHT31', 'sensor'],
} as const;
export type CourseAction = keyof typeof examples;
export function isCourseAction(action: unknown): action is CourseAction {
	return active && typeof action === 'string' && Object.hasOwn(examples, action);
}
export function courseOptions(target: string) {
	if (active && target === 'stm32f429ig') {
		const hint = '双灯与故障示例用 PB0、PB1，低电平点亮。SHT31 另接 PB6 时钟、PB7 数据和两只上拉电阻。';
		return Object.entries(examples).map(([action, [title]]) => ({ action, title, hint }));
	}
}

const stops = new WeakMap<Image, { label: string; address: number }[]>();
export function courseStops(image?: Image) {
	return image && stops.get(image);
}

// Only trusted, pinned examples can supply preset stop addresses. A local BIN
// with the same filename must never inherit another program's symbol table.
export async function courseImage(action: CourseAction, part: Board['mcu'], read: (file: string) => Promise<Uint8Array>) {
	const target = targets.get(part.profile);
	if (!courseOptions(target.id))
		throw new Error('示例固件与主控不匹配');
	const [title, file] = examples[action];
	const image = targets.bind(part, `${title} · ${file}.bin`, await read(`f429-${file}.bin`));
	if (action !== 'courseSensor') {
		const text = new TextDecoder().decode(await read('f429-points.json'));
		stops.set(image, JSON.parse(text));
	}
	return image;
}
