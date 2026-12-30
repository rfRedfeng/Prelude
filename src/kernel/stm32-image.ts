// The STM32 package owns the address space. All engines receive the same
// flat Flash image they already accept for BIN files, independent of host.
// Intel HEX records: https://onlinedocs.microchip.com/oxy/GUID-4DC87671-9D8E-428A-ADFE-98D694F9F089-en-US-7/GUID-DF9E479D-6BA8-49E3-A2A5-997BBA49D34D.html
export function stm32Firmware(base = 0x08000000) {
	return {
		extensions: ['.hex', '.bin'],
		imageLabel: '导入 .hex / .bin',
		decodeHex: (file: Uint8Array, capacity: number) => decodeHex(file, base, capacity),
	};
}

function decodeHex(file: Uint8Array, base: number, capacity: number) {
	const image = new Uint8Array(capacity).fill(0xff);
	const written = new Uint8Array(capacity);
	const address = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
	let line = 0, upper = 0, length = 0, eof = false;
	let pos = file[0] === 0xef && file[1] === 0xbb && file[2] === 0xbf ? 3 : 0;
	const fail = (reason: string): never => { throw Error('Intel HEX 第 ' + line + ' 行 · ' + reason); };
	function digit() {
		const c = file[pos++];
		if (c >= 48 && c <= 57) return c - 48;
		if (c >= 65 && c <= 70) return c - 55;
		if (c >= 97 && c <= 102) return c - 87;
		return fail('含非十六进制字符');
	}
	const byte = () => digit() * 16 + digit();
	const record = new Uint8Array(260);
	while (pos < file.length) {
		line++;
		const start = pos;
		while (pos < file.length && file[pos] !== 10 && file[pos] !== 13) pos++;
		const end = pos;
		if (pos < file.length && file[pos++] === 13 && file[pos] === 10) pos++;
		if (end === start) continue;
		if (eof) fail('结束记录后还有数据');
		if (file[start] !== 58 || end - start < 11) fail('记录头不完整，请使用 Intel HEX 文件');
		const next = pos;
		pos = start + 1;
		const count = byte();
		if (end - start !== 11 + count * 2) fail('记录长度不匹配');
		let sum = count;
		for (let i = 0; i < count + 4; i++) {
			record[i] = byte();
			sum += record[i];
		}
		pos = next;
		if ((sum & 0xff) !== 0) fail('校验和错误');
		const offset = record[0] * 256 + record[1], type = record[2];
		if (type !== 0 && offset !== 0) fail('控制记录地址应为 0000');
		switch (type) {
			case 0: {
				const at = upper + offset - base;
				if (!count) fail('空数据记录');
				if (at < 0 || at + count > capacity)
					fail(address(upper + offset) + ' 所在数据超出主 Flash ' + address(base) + '–' + address(base + capacity - 1));
				for (let i = 0; i < count; i++) {
					const index = at + i, value = record[i + 3];
					if (written[index] && image[index] !== value) fail(address(base + index) + ' 存在冲突数据');
					image[index] = value;
					written[index] = 1;
				}
				length = Math.max(length, at + count);
				break;
			}
			case 1:
				if (count !== 0) fail('结束记录长度错误');
				eof = true;
				break;
			case 2:
			case 4:
				if (count !== 2) fail('扩展地址长度错误');
				upper = (record[3] * 256 + record[4]) * (type === 4 ? 65536 : 16);
				break;
			case 3:
			case 5:
				// Start-address metadata never overrides the Cortex-M reset vector.
				if (count !== 4) fail('启动地址长度错误');
				break;
			default: fail('不支持的记录类型 ' + type);
		}
	}
	if (!eof) throw Error('Intel HEX 缺少结束记录');
	if (!length || written.subarray(0, 8).includes(0))
		throw Error('Intel HEX 缺少位于 ' + address(base) + ' 的初始栈和复位向量，请导出完整主 Flash');
	// A sparse image can otherwise pass a range-only reset-vector check with
	// a hole at the entry point. Never execute erased padding as the first opcode.
	const view = new DataView(image.buffer);
	const pc = view.getUint32(4, true);
	const entry = pc - 1 - base;
	if (!(pc & 1) || entry < 8 || entry + 2 > length || !written[entry] || !written[entry + 1]
		|| (view.getUint16(entry, true) >= 0xe800 && (!written[entry + 2] || !written[entry + 3])))
		throw Error('Intel HEX 复位向量没有指向完整的 Thumb 启动指令');
	return image.slice(0, length);
}
