export type Bytes = Uint8Array<ArrayBuffer>;

export function u16(value: number) {
	return Uint8Array.of(value >> 8, value & 255);
}

export function join(...parts: Uint8Array[]) {
	const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		data.set(part, offset);
		offset += part.length;
	}
	return data;
}

export function field(value: string) {
	const data = new TextEncoder().encode(value);
	if (data.length > 65535)
		throw new Error('MQTT 字段过长');
	return join(u16(data.length), data);
}

export function packet(header: number, ...parts: Uint8Array[]) {
	const body = join(...parts);
	const prefix = [header];
	let length = body.length;
	do {
		const low = length % 128;
		length = Math.floor(length / 128);
		prefix.push(low | (length ? 128 : 0));
	} while (length);
	return join(Uint8Array.from(prefix), body);
}
