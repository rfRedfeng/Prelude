import { field, packet, u16 } from '../../src/mqtt/packet.ts';

// Test fixture only. All application traffic still passes through the
// production MQTT session, including CONNECT, SUBACK and PUBACK.
export class OfflineBroker {
	emit;
	filters = new Map();
	retained = new Map();
	id = 0;

	transport = (_url, handlers) => {
		this.emit = handlers.data;
		handlers.open();
		return {
			send: bytes => this.accept(bytes),
			close: () => {
				this.emit = undefined;
				this.filters.clear();
			},
		};
	};

	deliver(topic, payload, qos = 1, retained = false) {
		const granted = this.filters.get(topic);
		if (granted === undefined)
			return;
		const acknowledged = qos && granted;
		this.id = this.id % 65535 + 1;
		const head = 0x30 | (acknowledged << 1) | Number(retained);
		this.emit?.(packet(head, field(topic), acknowledged ? u16(this.id) : new Uint8Array(), payload));
	}

	// The session sends exactly one complete packet per write.
	accept(bytes) {
		const header = bytes[0];
		let offset = 1;
		while (bytes[offset] & 128)
			offset++;
		offset++;
		const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.length - offset);
		const decoder = new TextDecoder();
		let pos = offset;
		const readField = () => {
			const size = view.getUint16(pos - offset);
			pos += 2 + size;
			return decoder.decode(bytes.subarray(pos - size, pos));
		};
		if (header === 0x10) {
			const valid = readField() === 'MQTT' && bytes[pos] === 4 && (bytes[pos + 1] & 63) === 2;
			this.emit?.(Uint8Array.of(0x20, 2, 0, valid ? 0 : 1));
		}
		else if (header === 0x82) {
			pos += 2;
			const topic = readField();
			const qos = bytes[pos];
			this.filters.set(topic, qos);
			this.emit?.(Uint8Array.of(0x90, 3, bytes[offset], bytes[offset + 1], qos));
			const last = this.retained.get(topic);
			if (last)
				this.deliver(topic, last.payload, last.qos, true);
		}
		else if ((header >> 4) === 3) {
			const topic = readField();
			const qos = (header >> 1) & 3;
			if (qos) {
				this.emit?.(Uint8Array.of(0x40, 2, bytes[pos], bytes[pos + 1]));
				pos += 2;
			}
			const payload = bytes.subarray(pos);
			if (header & 1) {
				if (payload.length)
					this.retained.set(topic, { payload, qos });
				else
					this.retained.delete(topic);
				if (this.retained.size > 128)
					this.retained.delete(this.retained.keys().next().value);
			}
			this.deliver(topic, payload, qos);
		}
		else if (header === 0xC0) {
			this.emit?.(Uint8Array.of(0xD0, 0));
		}
	}
}
