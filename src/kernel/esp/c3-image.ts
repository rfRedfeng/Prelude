export const maxImage = 16 * 1024 * 1024;
export type EspChip = 'C3' | 'S3';
function checkSegment(bytes: Uint8Array, chip: EspChip, application = false) {
	if (bytes.length < 48 || bytes.length > maxImage || bytes[0] !== 0xE9 || bytes[1] < 1 || bytes[1] > 16)
		throw new Error(`需要从地址 0 开始的 ESP32-${chip} 启动镜像或合并 .bin，最大 16 MiB`);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(12, true) !== (chip === 'C3' ? 5 : 9))
		throw new Error(`镜像芯片与 ESP32-${chip} 不匹配，请使用对应架构的固件`);
	if (!application && view.getUint32(32, true) === 0xABCD5432)
		throw new Error('请选择包含引导程序和分区表的合并镜像');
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
}

// A bare bootable RAM image has no partition table. For the default IDF
// layout, check each populated app slot as well as the first-stage image.
export function checkImage(bytes: Uint8Array, chip: EspChip = 'C3') {
	checkSegment(bytes, chip);
	const table = 0x8000;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < table + 2 || view.getUint16(table, true) !== 0x50AA)
		return;
	let present = false;
	for (let row = table; row < table + 0xC00; row += 32) {
		if (row + 32 > bytes.length)
			throw new Error('分区表截断');
		if (view.getUint16(row, true) !== 0x50AA)
			break;
		if (bytes[row + 2] !== 0)
			continue;
		const offset = view.getUint32(row + 4, true);
		const size = view.getUint32(row + 8, true);
		if (!size || offset < 0x9000 || offset + size > maxImage)
			throw new Error('应用分区超出 Flash 范围');
		if (offset >= bytes.length || bytes[offset] === 0xFF)
			continue;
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
}
