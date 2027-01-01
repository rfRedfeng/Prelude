// ESP32 uses dedicated 20-bit descriptor link addresses, just like GP-SPI.
// IDF v5.5.6 soc/esp32/register/soc/uhci_reg.h. Raw EOF and error polling.
impl SocBus {
    fn prelude_uhci_tx(&mut self) {
        let regs = &mut self.periph.prelude_uhci;
        if regs[0] & (1<<10) == 0 || regs[9] & (1<<29) == 0 { return; }
        let desc = 0x3ff0_0000 | (regs[9] & 0xfffff);
        regs[9] = (regs[9] & 0xfffff) | (1<<31);
        let mut bytes = Vec::new();
        let result = self.walk_chain(desc, |bus, _, d| {
            if !d.owner_dma || d.length > d.size || bytes.len() + d.length as usize > 4096 {
                return Err(DmaDescriptorFault::NotOwned { descriptor: d.addr });
            }
            let range = dma_range(d.buf, d.length as usize).ok_or(DmaDescriptorFault::BufferRead {
                descriptor:d.addr, address:d.buf, fault:Fault::Prohibited })?;
            bytes.extend_from_slice(&bus.dram[range]);
            Ok(true)
        });
        if result.is_ok() && !bytes.is_empty() && self.periph.uart[1].tx_out.len() + bytes.len() <= 4096 {
            self.periph.uart[1].tx_out.extend(bytes);
            self.periph.prelude_uhci[1] |= (1<<7) | (1<<8) | (1<<13);
        } else { self.periph.prelude_uhci[1] |= 1<<10; }
    }
    pub fn prelude_uhci_rx(&mut self, byte: u8) -> bool {
        let regs = &mut self.periph.prelude_uhci;
        if regs[0] & (1<<10) == 0 || regs[10] & (1<<29) == 0 { return false; }
        self.periph.prelude_rx.push(byte);
        let len = (regs[48] & 0x1fff) as usize;
        if self.periph.prelude_rx.len() < len.max(1) { return true; }
        let desc = 0x3ff0_0000 | (regs[10] & 0xfffff);
        regs[10] = (regs[10] & 0xfffff) | (1<<31);
        let data = std::mem::take(&mut self.periph.prelude_rx);
        if let Some(last) = self.dma_write_chain(desc, &data) {
            if let Some(ctrl) = self.dma_read_word(last) { self.dma_write_word(last, ctrl | (1<<30)); }
            self.periph.prelude_uhci[1] |= (1<<4) | (1<<5);
        } else { self.periph.prelude_uhci[1] |= 1<<9; }
        true
    }
}
