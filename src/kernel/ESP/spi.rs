// Stage immutable route masks, transfer timing and payload in the host buffer.
// CPU register reads stay side-effect free while the circuit clocks the bits.
#[no_mangle]
pub fn spi_abi() -> u32 { 2 }
#[no_mangle]
pub fn spi_begin() -> usize {
    with(|m| {
        let spi = &m.bus.periph.spi2;
        let Some(t) = &spi.wire else { return 0 };
        let p = m.bus.prelude_pins();
        BUF.with_borrow_mut(|b| {
            b.clear();
            for mask in [p.sclk, p.mosi, p.cs] {
                b.extend_from_slice(&mask.to_le_bytes());
            }
            for v in [p.miso.map_or(u32::MAX, u32::from), t.rx_len as u32, spi.read(0x10), spi.read(0x1c), spi.read(0xc), spi.read(0x20), spi.read(0x14), spi.read(0x18), spi.read(0x1c), 0] {
                b.extend_from_slice(&v.to_le_bytes());
            }
            b.extend_from_slice(&t.tx);
            b.len()
        })
    })
}
#[no_mangle]
pub fn spi_end(size: usize) {
    with(|m| BUF.with_borrow(|b| m.bus.prelude_complete(&b[..size])))
}
