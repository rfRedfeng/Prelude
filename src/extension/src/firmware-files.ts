import type { BuildSelection } from './firmware-import.ts';
import type { Board } from './board.ts';
import type { CourseAction } from './course-firmware.ts';
import type { ExampleAction } from './firmware-examples.ts';
import type { Image } from './firmware.ts';
import { courseImage, isCourseAction } from './course-firmware.ts';
import { integrated } from './engine-profile.ts';
import { exampleImage, isExampleAction } from './firmware-examples.ts';
import { readBuild, readSelection } from './firmware-import.ts';
import { targets } from './firmware.ts';

export async function asset(name: string) {
	const file = await eda.sys_FileSystem.getExtensionFile(`dist/${name}`);
	if (!file)
		throw new Error(`缺少扩展资源 ${name}`);
	return new Uint8Array(await file.arrayBuffer());
}

export type ImageCommand = CourseAction | ExampleAction | 'local' | BuildSelection;

export function isImageCommand(action: unknown): action is ImageCommand {
	return action === 'local' || isCourseAction(action) || isExampleAction(action)
		|| (!!action && typeof action === 'object' && 'build' in action && typeof action.build === 'string'
			&& /^[a-z0-9-]{1,64}$/i.test(action.build) && 'files' in action && Array.isArray(action.files)
			&& (!('flash' in action) || typeof action.flash === 'boolean'));
}

export async function imageFor(command: ImageCommand, mcu: Board['mcu'], previous?: Image): Promise<Image | undefined> {
	const target = targets.get(mcu.profile);
	if (isCourseAction(command))
		return courseImage(command, mcu, asset);
	if (typeof command === 'object' || (command === 'local' && target.importer)) {
		const base = previous && targets.matches(previous, mcu) ? previous.bytes : undefined;
		const input = typeof command === 'object' ? await readBuild(target, command, base) : await readSelection(target);
		if (!input) return;
		const image = targets.bind(mcu, input.name, input.bytes);
		return input.summary ? { ...image, summary: input.summary } : image;
	}
	if (command !== 'local') {
		const { title, asset: file, example } = exampleImage(command, target.id, integrated);
		const image = targets.bind(mcu, title, await asset(file));
		return example ? { ...image, example } : image;
	}
	const file = await eda.sys_FileSystem.openReadFileDialog(target.extensions.join(','), false);
	if (!file)
		return;
	if (file.size > target.limit)
		throw new Error(`固件过大 · ${target.hint}`);
	return targets.bind(mcu, file.name, new Uint8Array(await file.arrayBuffer()));
}
