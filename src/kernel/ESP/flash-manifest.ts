import type { EspChip } from './c3-image.ts';
import { maxImage } from './c3-image.ts';

export interface EspManifest {
	chip?: EspChip;
	files: { name: string; offset: number }[];
	bootloader?: string;
	partition?: string;
	app?: string;
}

function offset(value: unknown) {
	if (typeof value === 'string' && /^(?:0x[\da-f]+|\d+)$/i.test(value)) value = Number(value);
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= maxImage)
		throw Error('烧录清单的地址无效或超出 16 MiB Flash 范围');
	return value;
}

// Only return relative binary paths. The caller decides which selected build
// directory they belong to and whether it has access to those files.
function binaryPath(value: unknown) {
	if (typeof value !== 'string') throw Error('烧录清单中的文件名无效');
	const path = value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
	if (/[\x00-\x1f\x7f:*?"<>|#%]/.test(path) || !/\.bin$/i.test(path)
		|| path.split('/').some(p => !p || /[. ]$/.test(p) || /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(p)))
		throw Error('烧录清单只能引用编译目录内的 .bin 相对路径');
	return path;
}

function setChip(manifest: EspManifest, value: unknown) {
	const key = typeof value === 'string' && value.toLowerCase();
	const chip = key === 'esp32c3' ? 'C3' : key === 'esp32s3' ? 'S3' : undefined;
	if (!chip) throw Error('烧录清单的芯片不支持，请使用 ESP32-C3 或 ESP32-S3 的编译产物');
	if (manifest.chip && manifest.chip !== chip) throw Error('烧录清单的芯片型号不一致');
	manifest.chip = chip;
}

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function plain(entry: Record<string, unknown>) {
	for (const key of ['encrypted', 'encrypt', 'encrypt_files', 'encrypt-files']) {
		const flag = entry[key];
		if (flag !== undefined && flag !== false && flag !== 'false' && flag !== 0 && flag !== '0')
			throw Error('暂不支持加密烧录清单，请使用未加密的编译产物');
	}
}

function parseJSON(text: string) {
	let data: unknown;
	try { data = JSON.parse(text); }
	catch { throw Error('flasher_args.json 格式错误，请选择完整的 ESP-IDF 编译目录'); }
	if (!record(data) || !record(data.flash_files))
		throw Error('flasher_args.json 缺少 flash_files 文件地址表');

	// JSON.parse silently keeps the last duplicate key. Check object keys in
	// the already valid input before treating flash_files as an address map.
	const stack: Set<string>[] = [];
	for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
		if (token === '{') stack.push(new Set());
		else if (token === '}') stack.pop();
		else if (token.endsWith(':')) {
			const key = JSON.parse(token.slice(0, -1));
			const keys = stack[stack.length - 1];
			if (keys.has(key)) throw Error('flasher_args.json 含重复字段或地址');
			keys.add(key);
		}
	}

	const files = Object.entries(data.flash_files).map(([address, path]) => ({ name: binaryPath(path), offset: offset(address) }));
	const result: EspManifest = { files };
	plain(data);
	if (data.chip !== undefined) setChip(result, data.chip);
	if (data.extra_esptool_args !== undefined) {
		const extra = data.extra_esptool_args;
		if (!record(extra)) throw Error('烧录清单 extra_esptool_args 格式错误');
		plain(extra);
		if (extra.chip !== undefined) setChip(result, extra.chip);
	}
	if (data.write_flash_args !== undefined) {
		if (!Array.isArray(data.write_flash_args) || data.write_flash_args.some(arg => typeof arg !== 'string'))
			throw Error('烧录清单 write_flash_args 格式错误');
		if (data.write_flash_args.some(arg => /--encrypt/i.test(arg)))
			throw Error('暂不支持加密烧录清单，请使用未加密的编译产物');
	}

	const roles = new Map<string, 'bootloader' | 'partition' | 'app'>([
		['bootloader', 'bootloader'], ['partition-table', 'partition'], ['partition_table', 'partition'], ['app', 'app'],
	]);
	const assigned = new Set<string>();
	for (const [key, entry] of Object.entries(data)) {
		const role = roles.get(key);
		// IDF may also describe data images such as ota_data_initial.bin.
		if (!role && !(record(entry) && ('offset' in entry || 'file' in entry))) continue;
		if (!record(entry)) throw Error(`烧录清单 ${key} 信息不完整`);
		plain(entry);
		const name = binaryPath(entry.file);
		const address = offset(entry.offset);
		if (!files.some(file => file.name === name && file.offset === address))
			throw Error(`烧录清单 ${key} 与 flash_files 的文件名或地址不一致`);
		if (assigned.has(name) || (role && result[role])) throw Error('烧录清单文件角色重复或冲突');
		assigned.add(name);
		if (role) result[role] = name;
	}
	return result;
}

// flash_args is an esptool response file. Read literal options and pairs
// only, without running a command, expanding variables or following @files.
function parseArgs(text: string) {
	const result: EspManifest = { files: [] };
	const args = text.match(/"[^"\r\n]*"|'[^'\r\n]*'|\S+/g) ?? [];
	for (let i = 0; i < args.length; i++) {
		const token = args[i];
		if (/^--encrypt/i.test(token)) throw Error('暂不支持加密烧录清单');
		if (token.startsWith('-')) {
			const match = /^(--flash[_-](?:mode|size|freq)|-f[msf]|--chip)(?:=(.+))?$/.exec(token);
			if (!match) throw Error('flash_args 含不支持的参数，请选择 flasher_args.json');
			const value = match[2] ?? args[++i];
			if (!value || !/^[\w.-]+$/.test(value) || value.startsWith('-')) throw Error('flash_args 参数缺少有效值');
			if (match[1] === '--chip') setChip(result, value);
			continue;
		}
		const address = offset(token);
		const path = args[++i];
		if (!path) throw Error('flash_args 中的地址缺少 .bin 文件名');
		const quoted = /^(["'])(.*)\1$/.exec(path);
		result.files.push({ name: binaryPath(quoted ? quoted[2] : path), offset: address });
	}
	return result;
}

export function parseEspManifest(name: string, bytes: Uint8Array): EspManifest {
	const base = name.replaceAll('\\', '/').split('/').pop()?.toLowerCase();
	if (base !== 'flasher_args.json' && base !== 'flash_args')
		throw Error('请选择 flasher_args.json 或 flash_args 烧录清单');
	if (!bytes.length || bytes.length > 256 * 1024) throw Error('烧录清单为空或超过 256 KiB');
	let text: string;
	try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
	catch { throw Error('烧录清单不是有效的 UTF-8 文本'); }
	const result = base === 'flash_args' ? parseArgs(text) : parseJSON(text);
	if (!result.files.length || result.files.length > 256) throw Error('烧录清单中的文件数量无效');
	const addresses = new Set<number>();
	const names = new Set<string>();
	for (const file of result.files) {
		const key = file.name.toLowerCase();
		if (addresses.has(file.offset) || names.has(key)) throw Error('烧录清单含重复地址或文件路径');
		addresses.add(file.offset);
		names.add(key);
	}
	return result;
}
