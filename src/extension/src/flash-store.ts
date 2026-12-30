import type { BundledExample } from './firmware-examples.ts';
import { isBundledExample } from './firmware-examples.ts';

export interface FlashRecord {
	name: string;
	bytes: Uint8Array;
	summary?: string;
	example?: BundledExample;
}

export class FlashUnavailable extends Error {}

const maxBytes = 16 * 1024 * 1024;
const maxHeader = 64 * 1024;
const prefix = 8;
const pending = new WeakMap<SYS_FileSystem, Promise<void>>();

// Keep user-supplied text out of paths. The exact identity is checked again
// inside the file, so the filename alone can never bind an image to a chip.
export function stem(key: string) {
	let hash = 0xCBF29CE484222325n;
	for (let i = 0; i < key.length; i++)
		hash = BigInt.asUintN(64, (hash ^ BigInt(key.charCodeAt(i))) * 0x100000001B3n);
	return hash.toString(16).padStart(16, '0');
}

const table = Uint32Array.from({ length: 256 }, (_, value) => {
	for (let bit = 0; bit < 8; bit++)
		value = (value >>> 1) ^ (value & 1 ? 0xEDB88320 : 0);
	return value;
});

// Bytes 0..3 store the CRC of everything after them, including the header
// size, generation, identity and payload. This detects accidental damage.
function checksum(data: Uint8Array) {
	let crc = -1;
	for (let i = 4; i < data.length; i++)
		crc = (crc >>> 8) ^ table[(crc ^ data[i]) & 255];
	return ~crc >>> 0;
}

function valid(record: FlashRecord) {
	return typeof record.name === 'string' && !!record.name
		&& (record.summary === undefined || typeof record.summary === 'string')
		&& (record.example === undefined || isBundledExample(record.example))
		&& record.bytes.length > 0 && record.bytes.length <= maxBytes;
}

async function encode(key: string, generation: number, record: FlashRecord) {
	if (!valid(record))
		throw new Error('本地 Flash 固件无效或超过 16 MiB');
	const { name, summary, example, bytes } = record;
	// The host provides Blob even in contexts without TextEncoder/TextDecoder.
	const header = new Blob([JSON.stringify({ version: 1, generation, key, name, summary, example })]);
	if (header.size > maxHeader)
		throw new Error('本地 Flash 描述过长');
	const data = new Uint8Array(prefix + header.size + bytes.length);
	const view = new DataView(data.buffer);
	view.setUint32(4, header.size, true);
	data.set(bytes, prefix + header.size);
	data.set(new Uint8Array(await header.arrayBuffer()), prefix);
	view.setUint32(0, checksum(data), true);
	return new Blob([data], { type: 'application/octet-stream' });
}

class Corrupt extends Error {
	constructor() { super('本地 Flash 已损坏，请清除后重新烧录'); }
}

async function decode(key: string, file: File) {
	if (!Number.isSafeInteger(file.size) || file.size <= prefix || file.size > prefix + maxHeader + maxBytes)
		throw new Corrupt();
	const data = new Uint8Array(await access(() => file.arrayBuffer()));
	if (data.length !== file.size)
		throw new Corrupt();
	const view = new DataView(data.buffer);
	const end = prefix + view.getUint32(4, true);
	if (end > prefix + maxHeader || end >= data.length || checksum(data) !== view.getUint32(0, true))
		throw new Corrupt();
	let header;
	try {
		header = JSON.parse(await new Blob([data.subarray(prefix, end)]).text());
	}
	catch {
		throw new Corrupt();
	}
	if (header?.version !== 1 || !Number.isSafeInteger(header.generation) || header.generation < 1)
		throw new Corrupt();
	if (header.key !== key)
		throw new Error('本地 Flash 与当前器件身份不符');
	const record: FlashRecord = { name: header.name, bytes: data.subarray(end) };
	if (header.summary !== undefined)
		record.summary = header.summary;
	if (header.example !== undefined)
		record.example = header.example;
	if (!valid(record))
		throw new Corrupt();
	return { generation: header.generation as number, record };
}

async function access<T>(run: () => Promise<T>) {
	try {
		return await run();
	}
	catch {
		throw new FlashUnavailable('无法访问本地 Flash，请检查客户端的扩展外部交互权限和存储目录');
	}
}

export class FlashStore {
	private readonly fs: SYS_FileSystem;

	constructor(fs: SYS_FileSystem) {
		this.fs = fs;
	}

	// A second import or an unload must not race a write awaiting verification.
	private enqueue<T>(run: () => Promise<T>) {
		const task = (pending.get(this.fs) ?? Promise.resolve()).then(run);
		pending.set(this.fs, task.then(() => {}, () => {}));
		return task;
	}

	private async remove(path: string) {
		if (!await access(() => this.fs.deleteFileInFileSystem(path))
			|| await access(() => this.fs.existsPathInFileSystem(path))) {
			throw new FlashUnavailable('本地 Flash 文件未能删除');
		}
	}

	private async load(key: string, create: boolean, erase = false) {
		const fs = this.fs;
		const root = await access(() => fs.getEdaPath());
		if (!root || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(root) || typeof Blob !== 'function')
			throw new FlashUnavailable('当前客户端不支持本地 Flash 文件');
		const sep = root.includes('\\') ? '\\' : '/';
		const directory = `${root.replace(/[\\/]+$/, '')}${sep}Prelude-Flash-v1`;
		const base = `${directory}${sep}${stem(key)}`;
		const paths = ['a', 'b'].map(slot => `${base}.${slot}.bin`);
		const slots: { path: string; generation: number; record?: FlashRecord }[] = [];
		if (!await access(() => fs.existsPathInFileSystem(directory))) {
			if (!create)
				return { paths, slots };
			if (!await access(() => fs.createDirectoryInFileSystem(directory)))
				throw new FlashUnavailable('无法创建本地 Flash 目录');
		}
		for (const path of paths) {
			if (!await access(() => fs.existsPathInFileSystem(path)))
				continue;
			const file = await access(() => fs.readFileFromFileSystem(path));
			if (!file)
				throw new FlashUnavailable('无法读取已有的本地 Flash 文件');
			try {
				slots.push({ path, ...await decode(key, file) });
			}
			catch (error) {
				if (!erase || !(error instanceof Corrupt))
					throw error;
				// A damaged file may be the latest one. Erase it last so a
				// failed erase cannot make a superseded image bootable.
				slots.push({ path, generation: Infinity });
			}
		}
		slots.sort((a, b) => a.generation - b.generation);
		if (!erase && slots.length === 2 && slots[0].generation === slots[1].generation)
			throw new Corrupt();
		return { paths, slots };
	}

	read(key: string): Promise<FlashRecord | undefined> {
		return this.enqueue(async () => (await this.load(key, false)).slots.at(-1)?.record);
	}

	write(key: string, record: FlashRecord | undefined): Promise<void> {
		return this.enqueue(async () => {
			const { paths, slots } = await this.load(key, record !== undefined, record === undefined);
			if (record === undefined) {
				for (const slot of slots) await this.remove(slot.path);
				return;
			}
			const current = slots.at(-1);
			const generation = (current?.generation ?? 0) + 1;
			const path = paths.find(path => path !== current?.path)!;
			const blob = await encode(key, generation, record);
			if (slots.length === 2)
				await this.remove(path);
			try {
				if (!await access(() => this.fs.saveFileToFileSystem(path, blob)))
					throw new FlashUnavailable('本地 Flash 文件写入被拒绝');
				const saved = await access(() => this.fs.readFileFromFileSystem(path));
				if (!saved || saved.size !== blob.size)
					throw new FlashUnavailable('本地 Flash 文件未能完整写入');
				const checked = await decode(key, saved);
				if (checked.generation !== generation || checked.record.name !== record.name
					|| checked.record.summary !== record.summary || checked.record.example !== record.example
					|| checked.record.bytes.length !== record.bytes.length
					|| checked.record.bytes.some((byte, i) => byte !== record.bytes[i])) {
					throw new Error('本地 Flash 写入后校验失败');
				}
			}
			catch (error) {
				if (await access(() => this.fs.existsPathInFileSystem(path)))
					await this.remove(path);
				throw error;
			}
		});
	}
}
