// Wire ABI 2. USER1/USER2 contain the *bit* counts. esp32sim packs command
// and address separately into whole bytes, without the dummy period. Never
// feed those padding bits back into the RX FIFO or a DMA descriptor.
// ESP-IDF v5.5.6 (S31 v6.1), soc/spi_reg.h and hal/spi_ll.h.
export function spiFrame(view: DataView, abi: number) {
	const word = (offset: number) => view.getUint32(offset, true);
	const size = abi === 2 ? 64 : 48;
	if (view.byteLength < size) throw Error('SPI 寄存器快照不完整');
	const user = word(32);
	const classic = abi === 2 && !!word(60);
	if (abi !== 2 && (user >>> 29 || !(user & 1)))
		throw Error('当前内核缺少 SPI 分段寄存器，请使用配套内核');
	const user1 = abi === 2 ? word(48) : 0;
	const command = user >>> 31 ? (word(52) >>> 28) + 1 : 0;
	const address = user & (1 << 30) ? (user1 >>> (classic ? 26 : 27)) + 1 : 0;
	const dummy = user & (1 << 29) ? (user1 & 255) + 1 : 0;
	const mask = classic ? 0xffffff : 0x3ffff;
	const out = user & (1 << 27) ? (word(36) & mask) + 1 : 0;
	const input = user & (1 << 28) ? (word(abi === 2 ? 56 : 36) & mask) + 1 : 0;
	const prefix = command + address + dummy;
	const overlap = !!(user & 1);
	const bits = prefix + (overlap ? Math.max(out, input) : out + input);
	const idle = !!(word(44) & (1 << 29));
	const trailing = idle !== !!(user & (1 << (classic ? 7 : 9)));
	if (bits > 524288 || !bits || word(28) !== Math.ceil(input / 8))
		throw Error('SPI 数据长度无效或超出单次传输限制');
	const tx = new Uint8Array(Math.ceil(bits / 8));
	let src = size, dst = 0;
	function append(count: number) {
		if (src + Math.ceil(count / 8) > view.byteLength) throw Error('SPI 发送缓冲区不足');
		for (let i = 0; i < count; i++, dst++)
			if (view.getUint8(src + (i >> 3)) & (128 >> (i & 7))) tx[dst >> 3] |= 128 >> (dst & 7);
		src += Math.ceil(count / 8);
	}
	append(command);
	append(address);
	dst += dummy;
	append(out);
	return { tx, bits, idle, trailing, input, receiveAt: prefix + (overlap ? 0 : out) };
}
