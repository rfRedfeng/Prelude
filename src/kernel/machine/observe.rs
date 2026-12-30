impl Peripherals {
    pub(crate) fn prelude_hclk(&self) -> u32 {
        for slot in &self.peripherals {
            if let Some(r) = slot.peripheral.borrow_mut().as_any_mut().downcast_mut::<rcc::Rcc>() {
                return r.ahb_freq() as u32;
            }
        }
        0
    }
    pub(crate) fn prelude_gpio(&self, port: u8) -> Vec<u32> {
        for slot in &self.peripherals {
            if let Some(bank) = slot.peripheral.borrow_mut().as_any_mut().downcast_mut::<gpio::Gpio>() {
                if let Some(values) = bank.prelude_snapshot(port) { return values; }
            }
        }
        Vec::new()
    }
}
