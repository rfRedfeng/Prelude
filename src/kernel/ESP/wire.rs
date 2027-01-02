#[no_mangle]
pub fn wire_events() -> u32 {
    with(|m| std::mem::take(&mut m.bus.@I2C@.wire_event))
}
#[no_mangle]
pub fn reg(offset: u32) -> u32 {
    with(|m| {
        let v = m.bus.@I2C@.read(offset);
        #[cfg(xtensa)]
        if (0x58..=0x94).contains(&offset) {
            let code = [6,1,3,2,4,5,6,7][((v>>11)&7) as usize];
            return (v & !(7<<11)) | (code<<11)
        }
        v
    })
}
#[no_mangle]
pub fn tx() -> i32 { with(|m| m.bus.@I2C@.tx.pop_front().map_or(-1, i32::from)) }
#[no_mangle]
pub fn rx(data: u8) -> bool {
    with(|m| {
        let queue = &mut m.bus.@I2C@.rx;
        if queue.len() >= 32 { return false; }
        queue.push_back(data);
        true
    })
}
#[no_mangle]
pub fn command_done(slot: usize) { with(|m| m.bus.@I2C@.done(slot)); }
#[no_mangle]
pub fn finish(status: u32) {
    with(|m| {
        let ctl = &mut m.bus.@I2C@;
        ctl.wire_busy = false;
        ctl.nack = status & (1<<10) != 0;
        ctl.int_raw |= status;
        #[cfg(not(xtensa))]
        ctl.regs.write(0x80, ctl.regs.read(0x80) & !1);
        m.sync_irq();
    })
}
#[no_mangle]
pub fn wire_routes() -> usize {
    with(|m| {
        @ROUTES@
        BUF.with_borrow_mut(|b| {
            b.clear();
            for mask in [scl, sda, tx] { b.extend_from_slice(&mask.to_le_bytes()); }
            for pin in [scli, sdai, rx] { b.push(pin.unwrap_or(255)); }
            b.extend_from_slice(&baud.unwrap_or(0).to_le_bytes());
            b.append(&mut m.bus.@UART@.tx_out);
            b.len()
        })
    })
}
#[no_mangle]
pub fn wire_receive(byte: u8) {
    with(|m| {
        if m.bus.prelude_uhci_rx(byte) { m.sync_irq(); return; }
        m.bus.@UART@.wire_input(&[byte]);
        #[cfg(not(any(xtensa,s31)))]
        { m.bus.uart_busy = true; }
        m.sync_irq();
    })
}
