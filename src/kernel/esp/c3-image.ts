export const maxImage = 16 * 1024 * 1024;
export type EspChip = 'C3' | 'S3';
export const defaultTable = 0x8000;
export const sector = 0x1000;
const tableSize = 0xC00;

// IDF places esp_app_desc_t or esp_bootloader_desc_t at the start of
// the first segment, after the 24-byte header and 8-byte segment header.
// Older IDF bootloaders and standalone RAM programs have no descriptor.
export function imageKind(bytes: Uint8Array) {
	if (bytes[0] === 0xAA && bytes[1] === 0x50) return 'partition';
	if (bytes[0] !== 0xE9 || bytes.length < 36) return 'unknown';
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(32, true) === 0xABCD5432) return 'application';
	if (view.getUint32(28, true) >= 80 && bytes[32] === 0x50 && !bytes[33] && !bytes[34]) return 'bootloader';
	return 'image';
}

export function checkSegment(bytes: Uint8Array, chip: EspChip | { name: string; chip: number }, application = false) {
	const label = typeof chip === 'string' ? 'ESP32-' + chip : chip.name;
	const expected = typeof chip === 'string' ? (chip === 'C3' ? 5 : 9) : chip.chip;
	if (bytes.length < 48 || bytes.length > maxImage || bytes[0] !== 0xE9 || bytes[1] < 1 || bytes[1] > 16)
		throw new Error(`需要从地址 0 开始的 ${label} 启动镜像或合并 .bin，最大 16 MiB`);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(12, true) !== expected)
		throw new Error(`镜像芯片与 ${label} 不匹配，请使用对应架构的固件`);
	if (!application && imageKind(bytes) === 'application')
		throw new Error('只选了应用程序，缺少引导程序和分区表。请选择 build 目录、同时选三个 .bin 或使用合并镜像');
	let pos = 24;
	let sum = 0xEF;
	for (let i = 0; i < bytes[1]; i++) {
		if (pos + 8 > bytes.length)
			throw new Error('启动镜像缺少段头');
		const end = pos + 8 + view.getUint32(pos + 4, true);
		if (end > bytes.length)
			throw new Error('启动镜像数据段不完整');
		for (pos += 8; pos < end; pos++) sum ^= bytes[pos];
	}
	const check = pos | 15;
	if (bytes[check] !== sum || (bytes[23] === 1 && bytes.length < check + 33))
		throw new Error('启动镜像校验失败或已截断');
	return check + (bytes[23] === 1 ? 33 : 1);
}

export function readPartitions(bytes: Uint8Array, address: number) {
	if (!address || address % sector || address + sector > maxImage)
		throw new Error('分区表地址无效，请核对烧录清单');
	if (bytes.length < tableSize) throw new Error('分区表截断');
	const view = new DataView(bytes.buffer, bytes.byteOffset, tableSize);
	const entries: { offset: number; size: number; app: boolean; type: number }[] = [];
	for (let row = 0; row < tableSize; row += 32) {
		const magic = view.getUint16(row, true);
		if (magic === 0xFFFF || magic === 0xEBEB) break;
		if (magic !== 0x50AA) throw new Error('分区表条目无效');
		const type = bytes[row + 2];
		const offset = view.getUint32(row + 4, true);
		const size = view.getUint32(row + 8, true);
		// IDF can describe the primary bootloader and the table itself.
		if (type === 2 && offset === 0 && size === address) continue;
		if (type === 3 && offset === address && size === sector) continue;
		if (!size || offset < address + sector || offset + size > maxImage || offset % (type === 0 ? 0x10000 : sector))
			throw new Error('分区地址未对齐或超出 Flash 范围');
		if (entries.some(e => offset < e.offset + e.size && offset + size > e.offset))
			throw new Error('分区表中存在重叠分区');
		entries.push({ offset, size, app: type === 0, type });
	}
	if (!entries.some(e => e.app)) throw new Error('分区表缺少应用分区');
	return entries;
}

// A standalone RAM image does not have a partition table. For an IDF
// bootloader, require an actual table and at least one populated app.
export function checkedLayout(bytes: Uint8Array, chip: EspChip, table = defaultTable) {
	const end = checkSegment(bytes, chip);
	if (end > table || imageKind(bytes.subarray(table, table + 2)) !== 'partition') {
		if (end === bytes.length && imageKind(bytes) !== 'bootloader') return;
		// Revalidation at boot sees only a contiguous image. A custom
		// partition table can begin at a different flash sector boundary.
		table = Math.ceil(end / sector) * sector;
		while (table < bytes.length && (bytes[table] !== 0xAA || bytes[table + 1] !== 0x50)) table += sector;
		if (table >= bytes.length && imageKind(bytes) !== 'bootloader') return;
		if (table >= bytes.length)
			throw new Error('检测到引导程序，缺少分区表或应用程序。请选择 build 目录、同时选三个 .bin 或使用合并镜像');
	}
	let present = false;
	const partitions = readPartitions(bytes.subarray(table), table);
	for (const { offset, size, app } of partitions) {
		if (!app || offset >= bytes.length || bytes[offset] === 0xFF) continue;
		try {
			checkSegment(bytes.subarray(offset, offset + size), chip, true);
		}
		catch (e) {
			throw new Error(`应用分区校验失败 · ${(e as Error).message}`);
		}
		present = true;
	}
	if (!present)
		throw new Error('找不到完整应用分区，请使用合并固件');
	return { table, partitions };
}

export function checkImage(bytes: Uint8Array, chip: EspChip = 'C3') {
	checkedLayout(bytes, chip);
}
