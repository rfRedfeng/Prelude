// Generated per chip in the staged SoC. Use its existing interrupt source,
// descriptor validation, IN writeback and serial wire, never copy TX to RX.
impl SocBus {
    fn prelude_uart1_attached(&self) -> bool {
        let conf = self.@PERIPH@.prelude_uhci[0];
        @ATTACHED@
    }
    fn prelude_uhci_tx(&mut self) {
        if !self.prelude_uart1_attached() { return; }
        let Some(ch) = self.@BANK@.out_channel_for(@TRIGGER@) else { return };
        let room = @ROOM@;
        let channel = &mut self.@BANK@.out[ch];
        let mut data = Vec::new();
        let mut mem = esp_periph::gdma::SramOut { base: @BASE@, bytes: &mut self.@RAM@[@SKIP@..], channel };
        let result = esp_periph::gdma::gather_out(&mut mem, 4097, &mut data);
        channel.running = false;
        channel.buf_pos = 0;
        self.irq_dirty = true;
        match result {
            Ok(next) if !data.is_empty() && data.len() <= room => {
                channel.desc = next;
                if next == 0 { channel.int_raw |= 1 << 3; }
                @SEND@
            }
            _ => { channel.int_raw = (channel.int_raw & !3) | (1 << 2); }
        }
    }
    pub fn prelude_uhci_rx(&mut self, byte: u8) -> bool {
        if !self.prelude_uart1_attached() { return false; }
        let Some(ch) = self.@BANK@.in_channel_for(@TRIGGER@) else { return false };
        let regs = &self.@PERIPH@.prelude_uhci;
        let length = (regs[0] & (1<<9) != 0).then_some(regs[@LENGTH@] & 0x1fff).filter(|n| *n != 0);
        let mut channel = self.@BANK@.inp[ch];
        let mut changed = false;
        channel.receive(self, &[byte], length, false, @IO@, &mut changed);
        self.@BANK@.inp[ch] = channel;
        self.irq_dirty |= changed;
        true
    }
}
