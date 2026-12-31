impl Gpio {
    // An open-drain ODR=1 releases the wire. OR-ing the latch into IDR
    // masks another device's ACK or clock stretching. Sample the solved
    // net only on GPIO outputs, leaving upstream alternate routing intact.
    fn prelude_idr(&self, sys: &System, raw: u16) -> u32 {
        let mut bits = raw as u32;
        if self.otype == 0 { return bits; }
        let external = sys.p.gpio.borrow().input_snapshot(self.port);
        for pin in 0..16 {
            let mask = 1u32 << pin;
            if self.otype & mask == 0 || (self.mode >> (2 * pin)) & 3 != 1 { continue; }
            let high = if (external >> 16) & mask != 0 { external & mask != 0 }
                else { (self.pupd >> (2 * pin)) & 3 == 1 };
            bits &= !mask;
            if high { bits |= self.od & mask; }
        }
        bits
    }

    pub(crate) fn prelude_snapshot(&self, port: u8) -> Option<Vec<u32>> {
        if port != self.port { return None; }
        let mut af = 0u32;
        let mut high = 0u32;
        for i in 0..16 {
            let drive = if self.f1_layout { crate::system::f1_tim_pad_level(port, i) }
                else { crate::system::tim_pin_pad_level(port, i) };
            if let Some(bit) = drive {
                af |= 1 << i;
                if bit { high |= 1 << i; }
            }
        }
        Some(vec![self.mode, self.otype, self.pupd, self.od, af, high,
                  self.f1_crl, self.f1_crh, self.afrl, self.afrh])
    }
}
