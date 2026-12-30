import type { FirmwareFile, Target } from '../../core/contracts/index.ts';

interface Entry { name: string; size: number }
interface FlashEntry extends Entry { offset: number }
export type BuildSelection = { build: string } & (
	{ flash?: false; files: Entry[] } | { flash: true; files: FlashEntry[] }
);

function checkSize(file: Entry, limit: number) {
	if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > limit)
		throw new Error(`${file.name} 为空或超出大小限制，请检查编译产物`);
}

// Folder access stays in the browser's user-selected FileList. A controller
// can request only a bounded slice by index, never a host filesystem path.
async function readEntry(bus: SYS_MessageBus, topic: string, file: Entry, index: number): Promise<FirmwareFile> {
	const bytes = new Uint8Array(file.size);
	let offset = 0;
	while (offset < file.size) {
		const length = Math.min(64 * 1024, file.size - offset);
		await new Promise<void>((resolve, reject) => {
			const end = (message?: string) => {
				clearTimeout(timeout);
				reply.cancel();
				if (message) reject(new Error(message));
				else resolve();
			};
			const reply = bus.subscribe(topic + '-reply', data => {
				if (data?.index !== index || data.offset !== offset) return;
				if (!Array.isArray(data.bytes) || data.bytes.length !== length
					|| data.bytes.some((n: number) => !Number.isInteger(n) || n < 0 || n > 255))
					return end(`读取 ${file.name} 失败，请重新选择编译目录`);
				bytes.set(data.bytes, offset);
				end();
			});
			const timeout = setTimeout(() => end('编译目录读取超时，请保持主控面板打开并重试'), 12000);
			try { bus.publish(topic, { index, offset, length }); }
			catch { end('无法读取编译目录'); }
		});
		offset += length;
	}
	return { name: file.name, bytes };
}

async function readFlash(target: Target, topic: string, files: FlashEntry[], base?: Uint8Array) {
	const flash = target.importer?.flash;
	if (!flash) throw new Error('此主控不支持按地址烧录');
	if (!files.length) throw new Error('请勾选要写入的文件');
	let remaining = target.limit;
	for (const file of files) {
		if (typeof file?.name !== 'string' || !file.name) throw new Error('请选择文件');
		checkSize(file, remaining);
		if (!Number.isSafeInteger(file.offset) || file.offset < 0 || file.offset > target.limit - file.size)
			throw new Error(`${file.name} 的烧录地址无效或写入超出 Flash 范围`);
		remaining -= file.size;
	}
	const inputs = [];
	for (const [i, file] of files.entries()) {
		const input = await readEntry(eda.sys_MessageBus, topic, file, i);
		inputs.push({ ...input, offset: file.offset });
	}
	return flash.write(inputs, base);
}

const buildTopic = (selection: BuildSelection) => 'esp-cosim-build-' + selection.build;

// Reading the last chunk does not mean a write succeeded. A page or target
// change during import can still prevent the controller from binding it.
export async function withBuildReceipt<T>(selection: BuildSelection, run: () => Promise<T>, committed: () => boolean) {
	try {
		return await run();
	}
	finally {
		eda.sys_MessageBus.publish(buildTopic(selection), { done: true, ok: committed() });
	}
}

export async function readBuild(target: Target, selection: BuildSelection, base?: Uint8Array) {
	const { importer } = target;
	const topic = buildTopic(selection);
	const bus = eda.sys_MessageBus;
	if (!importer) throw new Error('此主控不支持目录导入');
	if (selection.flash) return readFlash(target, topic, selection.files, base);
	const files = selection.files;
	const paths = new Map<string, number>();
	for (const [index, file] of files.entries()) {
		if (typeof file?.name !== 'string' || !file.name || paths.has(file.name))
			throw new Error('编译目录中存在无效或重复文件名');
		paths.set(file.name, index);
	}
	// The IDF bootloader sub-build can have a separate manifest. Only
	// accept the selected root or a project with a direct build/ child.
	for (const prefix of ['', 'build/']) {
		const name = importer.manifests.find(key => paths.has(prefix + key));
		if (!name) continue;
		const index = paths.get(prefix + name)!;
		checkSize(files[index], 256 * 1024);
		const manifest = await readEntry(bus, topic, files[index], index);
		manifest.name = name;
		const binaries: FirmwareFile[] = [manifest];
		let remaining = target.limit;
		for (const path of importer.required(manifest)) {
			const i = paths.get(prefix + path);
			if (i === undefined) throw new Error(`清单引用的 ${path} 不在所选目录，请完整编译后重新选择 build`);
			checkSize(files[i], remaining);
			remaining -= files[i].size;
			const file = await readEntry(bus, topic, files[i], i);
			binaries.push({ name: path, bytes: file.bytes });
		}
		return importer.assemble(binaries);
	}
	throw new Error(`未找到 ${importer.manifests.join(' 或 ')}。请选择编译后的 build 目录，或用“选择 .bin”导入`);
}

export async function readSelection(target: Target) {
	const dialog = await eda.sys_FileSystem.openReadFileDialog(target.extensions, true);
	if (!dialog) return;
	// Older desktop versions sometimes return a single File for a lone pick.
	const files = Array.isArray(dialog) ? dialog : [dialog];
	if (!files.length) return;
	const inputs: FirmwareFile[] = [];
	let remaining = target.limit;
	for (const file of files) {
		checkSize(file, remaining);
		remaining -= file.size;
		inputs.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
	}
	return target.importer!.assemble(inputs);
}
